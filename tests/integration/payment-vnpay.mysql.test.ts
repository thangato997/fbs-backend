import { randomUUID } from 'node:crypto';
import { Op, QueryTypes } from 'sequelize';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { closeRedis, redis } from '../../src/config/redis.js';
import {
  AuditLog,
  Booking,
  BookingStatus,
  Payment,
  PaymentStatus,
} from '../../src/database/index.js';
import { sequelize } from '../../src/database/sequelize.js';
import {
  BookingExpirationJob,
  BOOKING_EXPIRATION_LOCK_KEY,
} from '../../src/modules/booking/booking-expiration.job.js';
import {
  onTicketIssueRequested,
  type TicketIssueRequestedEvent,
} from '../../src/modules/booking/booking.events.js';
import { PaymentService } from '../../src/modules/payment/payment.service.js';
import { signVnpayParams } from '../../src/modules/payment/vnpay.util.js';

// Real MySQL 8 + Redis run. Enable with RUN_DB_TESTS=1 against a disposable database
// whose name contains "test" (never the development database).
const runDbTests = process.env.RUN_DB_TESTS === '1';

function bookingCode(): string {
  return randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
}

describe.skipIf(!runDbTests)('VNPay payment concurrency against MySQL and Redis (BE-12)', () => {
  const paymentService = new PaymentService();
  const app = createApp({ paymentService });
  const returnUrl = `${new URL(env.FRONTEND_URL).origin}/booking/result/TEST01`;
  const bookingIds: number[] = [];

  async function createTestBooking(overrides: {
    ttlExpiresAt: Date;
    grandTotal?: string;
    status?: BookingStatus;
  }): Promise<Booking> {
    const grandTotal = overrides.grandTotal ?? '2030000.00';
    const booking = await Booking.create({
      bookingCode: bookingCode(),
      userId: null,
      promotionId: null,
      contactFullName: 'NGUYEN VAN AN',
      contactEmail: 'vnpay.test@email.com',
      contactPhone: '0909888684',
      status: overrides.status ?? BookingStatus.PENDING_PAYMENT,
      totalBaseFare: grandTotal,
      totalTax: '0.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '0.00',
      grandTotal,
      currency: 'VND',
      idempotencyKey: randomUUID(),
      ttlExpiresAt: overrides.ttlExpiresAt,
      vatInvoiceInfo: null,
    });
    bookingIds.push(Number(booking.id));
    return booking;
  }

  function signIpn(
    transactionRef: string,
    amountVnd: number,
    overrides: Record<string, string> = {},
  ): Record<string, string> {
    const payload: Record<string, string> = {
      vnp_TmnCode: env.VNPAY_TMN_CODE,
      vnp_TxnRef: transactionRef,
      vnp_Amount: String(amountVnd * 100),
      vnp_ResponseCode: '00',
      vnp_TransactionStatus: '00',
      vnp_TransactionNo: '99887766',
      vnp_SecureHashType: 'HmacSHA512',
      ...overrides,
    };
    return { ...payload, vnp_SecureHash: signVnpayParams(payload, env.VNPAY_HASH_SECRET) };
  }

  beforeAll(async () => {
    if (!env.DB_NAME.includes('test')) {
      throw new Error(`Refusing to run destructive DB tests on database "${env.DB_NAME}"`);
    }
    await redis.del(BOOKING_EXPIRATION_LOCK_KEY);
  });

  afterAll(async () => {
    if (bookingIds.length > 0) {
      const paymentRows = await Payment.findAll({
        where: { bookingId: { [Op.in]: bookingIds } },
        attributes: ['id'],
      });
      const paymentIds = paymentRows.map((row) => Number(row.id));
      if (paymentIds.length > 0) {
        await AuditLog.destroy({
          where: { entityName: 'payments', entityId: { [Op.in]: paymentIds } },
        });
      }
      await AuditLog.destroy({
        where: { entityName: 'bookings', entityId: { [Op.in]: bookingIds } },
      });
      await Payment.destroy({ where: { bookingId: { [Op.in]: bookingIds } } });
      await Booking.destroy({ where: { id: { [Op.in]: bookingIds } } });
    }
    await redis.del(BOOKING_EXPIRATION_LOCK_KEY);
    await sequelize.close();
    await closeRedis();
  });

  it('creates strictly one payment row under concurrent initiate requests with the same Idempotency-Key', async () => {
    const booking = await createTestBooking({
      ttlExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    const idempotencyKey = randomUUID();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/v1/public/payments/initiate')
          .set('Idempotency-Key', idempotencyKey)
          .send({
            bookingId: Number(booking.id),
            paymentMethod: 'VNPAY_QR',
            returnUrl,
          }),
      ),
    );

    expect(responses.every((res) => res.status === 200)).toBe(true);
    const paymentIds = new Set(responses.map((res) => res.body.data.paymentId));
    expect(paymentIds.size).toBe(1);

    const rows = await sequelize.query<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM payments WHERE idempotency_key = :key',
      { replacements: { key: idempotencyKey }, type: QueryTypes.SELECT },
    );
    expect(Number(rows[0]?.total)).toBe(1);
  });

  it('processes concurrent duplicate IPNs exactly once with RspCode 00 once and 02 thereafter', async () => {
    const booking = await createTestBooking({
      ttlExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    const initiated = await request(app)
      .post('/api/v1/public/payments/initiate')
      .set('Idempotency-Key', randomUUID())
      .send({
        bookingId: Number(booking.id),
        paymentMethod: 'VNPAY_QR',
        returnUrl,
      });
    const transactionRef = initiated.body.data.transactionRef as string;
    const ipnQuery = signIpn(transactionRef, 2030000);

    const events: TicketIssueRequestedEvent[] = [];
    const unsubscribe = onTicketIssueRequested((event) => {
      if (event.bookingId === Number(booking.id)) {
        events.push(event);
      }
    });

    try {
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app).get('/api/v1/webhooks/payments/vnpay').query(ipnQuery),
        ),
      );
      const codes = responses.map((res) => res.body.RspCode as string);
      expect(codes.filter((code) => code === '00')).toHaveLength(1);
      expect(codes.filter((code) => code === '02')).toHaveLength(4);
      expect(events).toHaveLength(1);

      const refreshed = await Booking.findByPk(booking.id);
      expect(refreshed?.status).toBe(BookingStatus.PAID_PENDING_TICKET);
    } finally {
      unsubscribe();
    }
  });

  it('serializes BE-11 expiration job and BE-12 IPN via FOR UPDATE without leaving EXPIRED + SUCCESS', async () => {
    const booking = await createTestBooking({
      ttlExpiresAt: new Date(Date.now() - 5_000),
    });
    const payment = await Payment.create({
      bookingId: booking.id,
      paymentGateway: 'VNPAY_QR',
      transactionRef: `${booking.bookingCode}${randomUUID().replace(/-/g, '').slice(0, 24).toUpperCase()}`,
      gatewayTransId: null,
      idempotencyKey: randomUUID(),
      amount: booking.grandTotal,
      status: PaymentStatus.PENDING,
      rawCallback: null,
      paidAt: null,
    });

    const expirationJob = new BookingExpirationJob({
      clock: () => new Date(),
    });
    const events: TicketIssueRequestedEvent[] = [];
    const unsubscribe = onTicketIssueRequested((event) => {
      if (event.bookingId === Number(booking.id)) {
        events.push(event);
      }
    });

    try {
      const [expirationResult] = await Promise.all([
        expirationJob.runOnce(),
        paymentService.processVnpayWebhook({
          params: signIpn(payment.transactionRef, 2030000),
          ipAddress: '127.0.0.1',
          source: 'GET',
        }),
      ]);
      expect(expirationResult.lockAcquired).toBe(true);

      const refreshedBooking = await Booking.findByPk(booking.id);
      const refreshedPayment = await Payment.findByPk(payment.id);
      expect(refreshedPayment?.status).toBe(PaymentStatus.SUCCESS);
      expect([BookingStatus.PAID_PENDING_TICKET, BookingStatus.LATE_PAYMENT]).toContain(
        refreshedBooking?.status,
      );
      if (refreshedBooking?.status === BookingStatus.LATE_PAYMENT) {
        expect(events).toHaveLength(0);
      } else {
        expect(events).toHaveLength(1);
      }
    } finally {
      unsubscribe();
    }
  });
});
