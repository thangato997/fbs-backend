import type { Transaction } from 'sequelize';
import { UniqueConstraintError } from 'sequelize';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import {
  auditLogRepository,
  type AuditLog,
  type Booking,
  bookingRepository,
  BookingStatus,
  type Payment,
  paymentRepository,
  PaymentStatus,
  type VatInvoiceInfo,
} from '../../src/database/index.js';
import { sequelize } from '../../src/database/sequelize.js';
import {
  onTicketIssueRequested,
  type TicketIssueRequestedEvent,
} from '../../src/modules/booking/booking.events.js';
import { signVnpayParams, verifyVnpaySignature } from '../../src/modules/payment/vnpay.util.js';

const FIXED_NOW = new Date('2027-02-20T00:00:00.000Z');
const TTL_EXPIRES_AT = new Date('2027-02-20T00:15:00.000Z');
const RETURN_URL = `${new URL(env.FRONTEND_URL).origin}/booking/result/VX8K9P`;
const IDEMPOTENCY_KEY = '550e8400-e29b-41d4-a716-446655440000';
const SECOND_IDEMPOTENCY_KEY = '660e8400-e29b-41d4-a716-446655440001';
const TRANSACTION = { LOCK: { UPDATE: 'UPDATE' } } as unknown as Transaction;
const INITIATE_PATH = '/api/v1/public/payments/initiate';
const WEBHOOK_POST_PATH = '/api/v1/webhooks/payments/vnpay';
const WEBHOOK_GET_PATH = '/api/v1/webhooks/payments/vnpay';

interface BookingRow {
  id: number;
  bookingCode: string;
  userId: number | null;
  promotionId: number | null;
  contactFullName: string;
  contactEmail: string;
  contactPhone: string;
  status: BookingStatus;
  totalBaseFare: string;
  totalTax: string;
  totalServiceFee: string;
  totalAncillary: string;
  discountAmount: string;
  grandTotal: string;
  currency: string;
  idempotencyKey: string;
  ttlExpiresAt: Date;
  vatInvoiceInfo: VatInvoiceInfo | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PaymentRow {
  id: number;
  bookingId: number;
  paymentGateway: string;
  transactionRef: string;
  gatewayTransId: string | null;
  idempotencyKey: string;
  amount: string;
  status: PaymentStatus;
  rawCallback: Record<string, unknown> | null;
  paidAt: Date | null;
  createdAt: Date;
}

function createBookingRow(overrides: Partial<BookingRow> = {}): BookingRow {
  return {
    id: 90012,
    bookingCode: 'VX8K9P',
    userId: null,
    promotionId: null,
    contactFullName: 'NGUYEN VAN AN',
    contactEmail: 'an.nguyen@email.com',
    contactPhone: '0909888684',
    status: BookingStatus.PENDING_PAYMENT,
    totalBaseFare: '1450000.00',
    totalTax: '440000.00',
    totalServiceFee: '0.00',
    totalAncillary: '0.00',
    discountAmount: '0.00',
    grandTotal: '2030000.00',
    currency: 'VND',
    idempotencyKey: 'booking-idempotency-key',
    ttlExpiresAt: TTL_EXPIRES_AT,
    vatInvoiceInfo: null,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    ...overrides,
  };
}

function createPaymentRow(overrides: Partial<PaymentRow> = {}): PaymentRow {
  return {
    id: 88001,
    bookingId: 90012,
    paymentGateway: 'VNPAY_QR',
    transactionRef: 'VX8K9PTESTREF000000000001',
    gatewayTransId: null,
    idempotencyKey: IDEMPOTENCY_KEY,
    amount: '2030000.00',
    status: PaymentStatus.PENDING,
    rawCallback: null,
    paidAt: null,
    createdAt: FIXED_NOW,
    ...overrides,
  };
}

describe('VNPay Sandbox payment initiation & IPN (BE-12)', () => {
  const app = createApp();
  let booking: BookingRow | null;
  let payments: PaymentRow[];
  let audits: Array<Record<string, unknown>>;
  let nextPaymentId: number;
  let ticketEvents: TicketIssueRequestedEvent[];
  let unsubscribeTicketEvents: (() => void) | null;

  function installMocks(): void {
    vi.spyOn(sequelize, 'transaction').mockImplementation((async (...args: unknown[]) => {
      const callback = args[args.length - 1] as (transaction: Transaction) => Promise<unknown>;
      return callback(TRANSACTION);
    }) as never);

    vi.spyOn(bookingRepository, 'findByIdForUpdate').mockImplementation(async (id) => {
      if (!booking || booking.id !== id) {
        return null;
      }
      return { ...booking } as unknown as Booking;
    });
    vi.spyOn(bookingRepository, 'findById').mockImplementation(async (id) => {
      if (!booking || booking.id !== Number(id)) {
        return null;
      }
      return { ...booking } as unknown as Booking;
    });
    vi.spyOn(bookingRepository, 'updateWhere').mockImplementation(async (values, where) => {
      if (!booking) {
        return 0;
      }
      const typedWhere = where as { id?: number | string; status?: BookingStatus };
      if (booking.id !== Number(typedWhere.id)) {
        return 0;
      }
      if (typedWhere.status !== undefined && booking.status !== typedWhere.status) {
        return 0;
      }
      Object.assign(booking, values as Record<string, unknown>);
      return 1;
    });

    vi.spyOn(paymentRepository, 'findByIdempotencyKey').mockImplementation(async (key) => {
      const found = payments.find((payment) => payment.idempotencyKey === key);
      return found ? (found as unknown as Payment) : null;
    });
    vi.spyOn(paymentRepository, 'findByTransactionRef').mockImplementation(async (ref) => {
      const found = payments.find((payment) => payment.transactionRef === ref);
      return found ? (found as unknown as Payment) : null;
    });
    vi.spyOn(paymentRepository, 'findById').mockImplementation(async (id) => {
      const found = payments.find((payment) => payment.id === Number(id));
      return found ? (found as unknown as Payment) : null;
    });
    vi.spyOn(paymentRepository, 'create').mockImplementation(async (data) => {
      if (payments.some((payment) => payment.idempotencyKey === data.idempotencyKey)) {
        throw new UniqueConstraintError({
          message: 'Duplicate entry for idempotency_key',
          errors: [],
          fields: { idempotency_key: String(data.idempotencyKey) },
        });
      }
      const created: PaymentRow = {
        id: nextPaymentId++,
        bookingId: Number(data.bookingId),
        paymentGateway: String(data.paymentGateway),
        transactionRef: String(data.transactionRef),
        gatewayTransId: (data.gatewayTransId as string | null | undefined) ?? null,
        idempotencyKey: String(data.idempotencyKey),
        amount: String(data.amount),
        status: (data.status as PaymentStatus | undefined) ?? PaymentStatus.PENDING,
        rawCallback: (data.rawCallback as Record<string, unknown> | null | undefined) ?? null,
        paidAt: (data.paidAt as Date | null | undefined) ?? null,
        createdAt: (data.createdAt as Date | undefined) ?? FIXED_NOW,
      };
      payments.push(created);
      return created as unknown as Payment;
    });
    vi.spyOn(paymentRepository, 'updateWhere').mockImplementation(async (values, where) => {
      const targetId = Number((where as { id?: number | string }).id);
      const target = payments.find((payment) => payment.id === targetId);
      if (!target) {
        return 0;
      }
      Object.assign(target, values as Record<string, unknown>);
      return 1;
    });
    vi.spyOn(auditLogRepository, 'append').mockImplementation(async (data) => {
      audits.push(data as unknown as Record<string, unknown>);
      return {} as never;
    });
    vi.spyOn(auditLogRepository, 'findByEntity').mockImplementation(
      async (entityName, entityId) => {
        return audits
          .filter(
            (entry) =>
              entry.entityName === entityName && Number(entry.entityId) === Number(entityId),
          )
          .reverse() as unknown as AuditLog[];
      },
    );
  }

  function seedPayment(overrides: Partial<PaymentRow> = {}): PaymentRow {
    const payment = createPaymentRow(overrides);
    payments.push(payment);
    return payment;
  }

  function initiateBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      bookingId: 90012,
      paymentMethod: 'VNPAY_QR',
      returnUrl: RETURN_URL,
      ...overrides,
    };
  }

  function buildIpnPayload(
    payment: PaymentRow,
    overrides: Record<string, string> = {},
    secret: string = env.VNPAY_HASH_SECRET,
  ): Record<string, string> {
    const base: Record<string, string> = {
      vnp_TxnRef: payment.transactionRef,
      vnp_Amount: '203000000',
      vnp_ResponseCode: '00',
      vnp_TransactionNo: '14012345',
      vnp_BankCode: 'NCB',
      vnp_PayDate: '20270220070000',
      vnp_OrderInfo: 'Thanh toan ve VX8K9P',
      vnp_SecureHashType: 'HmacSHA512',
      ...overrides,
    };
    return { ...base, vnp_SecureHash: signVnpayParams(base, secret) };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW);
    booking = createBookingRow();
    payments = [];
    audits = [];
    nextPaymentId = 88001;
    ticketEvents = [];
    unsubscribeTicketEvents = onTicketIssueRequested((event) => {
      ticketEvents.push(event);
    });
    installMocks();
  });

  afterEach(() => {
    unsubscribeTicketEvents?.();
    unsubscribeTicketEvents = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('POST /api/v1/public/payments/initiate', () => {
    it('creates a PENDING payment, persists audit log and returns a signed VNPay Sandbox URL', async () => {
      const response = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toMatchObject({
        paymentId: 88001,
        bookingId: 90012,
        pnrCode: 'VX8K9P',
        paymentMethod: 'VNPAY_QR',
        amount: 2030000,
        currency: 'VND',
        status: 'PENDING',
        qrCodeData: null,
        qrImageUrl: null,
        ttlExpiresAt: '2027-02-20T00:15:00.000Z',
      });
      expect(response.body.data.transactionRef).toMatch(/^VX8K9P[A-F0-9]{24}$/);

      expect(payments).toHaveLength(1);
      expect(payments[0]).toMatchObject({
        id: 88001,
        bookingId: 90012,
        paymentGateway: 'VNPAY_QR',
        transactionRef: response.body.data.transactionRef,
        idempotencyKey: IDEMPOTENCY_KEY,
        amount: '2030000.00',
        status: PaymentStatus.PENDING,
        paidAt: null,
        createdAt: FIXED_NOW,
      });
      expect(booking?.status).toBe(BookingStatus.PENDING_PAYMENT);

      const paymentUrl = new URL(response.body.data.paymentUrl as string);
      expect(`${paymentUrl.origin}${paymentUrl.pathname}`).toBe(env.VNPAY_PAYMENT_URL);
      expect(paymentUrl.searchParams.get('vnp_Version')).toBe('2.1.0');
      expect(paymentUrl.searchParams.get('vnp_Command')).toBe('pay');
      expect(paymentUrl.searchParams.get('vnp_TmnCode')).toBe(env.VNPAY_TMN_CODE);
      expect(paymentUrl.searchParams.get('vnp_Amount')).toBe('203000000');
      expect(paymentUrl.searchParams.get('vnp_BankCode')).toBe('VNPAYQR');
      expect(paymentUrl.searchParams.get('vnp_CreateDate')).toBe('20270220070000');
      expect(paymentUrl.searchParams.get('vnp_ExpireDate')).toBe('20270220071500');
      expect(paymentUrl.searchParams.get('vnp_CurrCode')).toBe('VND');
      expect(paymentUrl.searchParams.get('vnp_Locale')).toBe('vn');
      expect(paymentUrl.searchParams.get('vnp_ReturnUrl')).toBe(RETURN_URL);
      expect(paymentUrl.searchParams.get('vnp_TxnRef')).toBe(
        response.body.data.transactionRef,
      );
      expect(paymentUrl.searchParams.get('vnp_SecureHashType')).toBe('HmacSHA512');
      const parsedParams = Object.fromEntries(paymentUrl.searchParams.entries());
      expect(
        verifyVnpaySignature(parsedParams, parsedParams.vnp_SecureHash, env.VNPAY_HASH_SECRET),
      ).toBe(true);

      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        action: 'PAYMENT_INITIATED',
        entityName: 'payments',
        entityId: 88001,
        oldValues: null,
        newValues: expect.objectContaining({
          bookingId: 90012,
          pnrCode: 'VX8K9P',
          paymentGateway: 'VNPAY_QR',
          transactionRef: response.body.data.transactionRef,
          amount: 2030000,
          status: PaymentStatus.PENDING,
        }),
      });
    });

    it('replays the same payment for a repeated Idempotency-Key without creating a second row', async () => {
      const first = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      const second = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body.data).toEqual(first.body.data);
      expect(payments).toHaveLength(1);
      expect(audits).toHaveLength(1);
    });

    it('returns 409 IDEMPOTENCY_CONFLICT when the key is reused with a different payload', async () => {
      await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());

      const conflict = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ paymentMethod: 'NAPAS_ATM' }));

      expect(conflict.status).toBe(409);
      expect(conflict.body.success).toBe(false);
      expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(payments).toHaveLength(1);
    });

    it('handles a concurrent unique-key race by replaying the winning payment', async () => {
      const raceWinner = seedPayment();
      const findByIdempotencyKeyMock = vi.mocked(paymentRepository.findByIdempotencyKey);
      findByIdempotencyKeyMock.mockReset();
      findByIdempotencyKeyMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValue(raceWinner as unknown as Payment);
      const createMock = vi.mocked(paymentRepository.create);
      createMock.mockRejectedValueOnce(
        new UniqueConstraintError({
          message: 'Duplicate entry for idempotency_key',
          errors: [],
          fields: { idempotency_key: IDEMPOTENCY_KEY },
        }),
      );

      const response = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());

      expect(response.status).toBe(200);
      expect(response.body.data.paymentId).toBe(raceWinner.id);
      expect(createMock).toHaveBeenCalledTimes(1);
      expect(findByIdempotencyKeyMock).toHaveBeenCalledTimes(3);
    });

    it('rejects missing or invalid Idempotency-Key with 400 VALIDATION_FAILED', async () => {
      const missing = await request(app).post(INITIATE_PATH).send(initiateBody());
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('VALIDATION_FAILED');
      expect(missing.body.error.details[0].field).toBe('Idempotency-Key');

      const invalid = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', 'not-a-uuid-v4')
        .send(initiateBody());
      expect(invalid.status).toBe(400);
      expect(invalid.body.error.code).toBe('VALIDATION_FAILED');
      expect(invalid.body.error.details[0].field).toBe('Idempotency-Key');
      expect(payments).toHaveLength(0);
    });

    it('validates VAT invoice fields and stores vatInvoiceInfo on the booking', async () => {
      const invalid = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(
          initiateBody({
            vatInvoice: { required: true, taxCode: '123', email: 'not-an-email' },
          }),
        );
      expect(invalid.status).toBe(400);
      expect(invalid.body.error.code).toBe('VALIDATION_FAILED');
      const issueFields = invalid.body.error.details.map(
        (detail: { field?: string }) => detail.field,
      );
      expect(issueFields).toEqual(
        expect.arrayContaining([
          'vatInvoice.taxCode',
          'vatInvoice.companyName',
          'vatInvoice.address',
          'vatInvoice.email',
        ]),
      );
      expect(payments).toHaveLength(0);
      expect(booking?.vatInvoiceInfo).toBeNull();

      const vatInvoice = {
        required: true,
        taxCode: '0312456789',
        companyName: 'CONG TY TNHH CONG NGHE ABC',
        address: '123 Nguyen Hue, Quan 1',
        email: 'ketoan@abc-tech.vn',
      };
      const valid = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ vatInvoice }));
      expect(valid.status).toBe(200);
      expect(booking?.vatInvoiceInfo).toEqual({
        taxCode: vatInvoice.taxCode,
        companyName: vatInvoice.companyName,
        address: vatInvoice.address,
        email: vatInvoice.email,
      });
    });

    it('rejects unsupported payment methods with 400 VALIDATION_FAILED', async () => {
      const response = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ paymentMethod: 'MOMO' }));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      expect(response.body.error.details[0].field).toBe('paymentMethod');
      expect(payments).toHaveLength(0);
    });

    it('returns 400 BOOKING_NOT_FOUND when the booking does not exist and 409 when its status is not PENDING_PAYMENT', async () => {
      const missingBooking = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ bookingId: 99999 }));
      expect(missingBooking.status).toBe(400);
      expect(missingBooking.body.error.code).toBe('BOOKING_NOT_FOUND');
      expect(missingBooking.body.error.details[0].field).toBe('bookingId');

      booking = createBookingRow({ status: BookingStatus.PAID_PENDING_TICKET });
      const badState = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(badState.status).toBe(409);
      expect(badState.body.error.code).toBe('VALIDATION_FAILED');
      expect(badState.body.error.details[0].field).toBe('bookingId');
      expect(payments).toHaveLength(0);
    });

    it('returns 410 TTL_EXPIRED when the booking is EXPIRED or its TTL has elapsed', async () => {
      booking = createBookingRow({ status: BookingStatus.EXPIRED });
      const expired = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(expired.status).toBe(410);
      expect(expired.body.error.code).toBe('TTL_EXPIRED');

      booking = createBookingRow({
        status: BookingStatus.PENDING_PAYMENT,
        ttlExpiresAt: new Date(FIXED_NOW.getTime()),
      });
      const ttlElapsed = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', SECOND_IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(ttlElapsed.status).toBe(410);
      expect(ttlElapsed.body.error.code).toBe('TTL_EXPIRED');
      expect(payments).toHaveLength(0);
    });

    it('rejects a zero-total booking with 400 VALIDATION_FAILED', async () => {
      booking = createBookingRow({ grandTotal: '0.00' });
      const response = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      expect(response.body.error.details[0].field).toBe('bookingId');
      expect(payments).toHaveLength(0);
    });

    it('returns 410 TTL_EXPIRED when replaying a PENDING payment after TTL expiry', async () => {
      const first = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(first.status).toBe(200);

      booking = createBookingRow({ status: BookingStatus.EXPIRED });
      const replayExpired = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(replayExpired.status).toBe(410);
      expect(replayExpired.body.error.code).toBe('TTL_EXPIRED');

      booking = createBookingRow({
        status: BookingStatus.PENDING_PAYMENT,
        ttlExpiresAt: new Date(FIXED_NOW.getTime() - 1000),
      });
      const replayElapsed = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(replayElapsed.status).toBe(410);
      expect(replayElapsed.body.error.code).toBe('TTL_EXPIRED');
    });

    it('returns 409 IDEMPOTENCY_CONFLICT when replaying with a different returnUrl or vatInvoice', async () => {
      const first = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(first.status).toBe(200);

      const diffReturnUrl = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ returnUrl: `${RETURN_URL}?other=1` }));
      expect(diffReturnUrl.status).toBe(409);
      expect(diffReturnUrl.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

      const diffVat = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(
          initiateBody({
            vatInvoice: {
              required: true,
              taxCode: '0312456789',
              companyName: 'ABC',
              address: '123 Street',
              email: 'tax@abc.vn',
            },
          }),
        );
      expect(diffVat.status).toBe(409);
      expect(diffVat.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    });

    it('uses an immutable requestFingerprint so later VAT mutations do not break replay', async () => {
      const vatInvoice = {
        required: true,
        taxCode: '0312456789',
        companyName: 'ABC',
        address: '123 Street',
        email: 'tax@abc.vn',
      };
      const first = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ vatInvoice }));
      expect(first.status).toBe(200);
      expect(booking?.vatInvoiceInfo).toMatchObject({ taxCode: '0312456789' });

      // A second payment attempt clears VAT on the booking.
      const second = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', SECOND_IDEMPOTENCY_KEY)
        .send(initiateBody({ vatInvoice: { required: false } }));
      expect(second.status).toBe(200);
      expect(booking?.vatInvoiceInfo).toBeNull();

      // Replaying K1 with its original payload still succeeds (no false 409).
      const replaySame = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ vatInvoice }));
      expect(replaySame.status).toBe(200);
      expect(replaySame.body.data.paymentId).toBe(first.body.data.paymentId);

      // Replaying K1 with vatInvoice omitted is rejected (no false 200).
      const replayOmitted = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(replayOmitted.status).toBe(409);
      expect(replayOmitted.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    });

    it('replays a SUCCESS payment with paymentUrl: null even after booking leaves PENDING_PAYMENT', async () => {
      seedPayment({ status: PaymentStatus.SUCCESS, paidAt: FIXED_NOW });
      booking = createBookingRow({ status: BookingStatus.PAID_PENDING_TICKET });

      const replay = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody());
      expect(replay.status).toBe(200);
      expect(replay.body.data.status).toBe('SUCCESS');
      expect(replay.body.data.paymentUrl).toBeNull();
    });

    it('clears existing vatInvoiceInfo when vatInvoice.required is false', async () => {
      booking = createBookingRow({
        vatInvoiceInfo: {
          taxCode: '0312456789',
          companyName: 'OLD CO',
          address: 'Old Address',
          email: 'old@co.vn',
        },
      });
      const response = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ vatInvoice: { required: false, email: '' } }));

      expect(response.status).toBe(200);
      expect(booking.vatInvoiceInfo).toBeNull();
    });

    it('rejects untrusted returnUrl origins and supports Accept-Language: en and bank code mappings', async () => {
      const untrusted = await request(app)
        .post(INITIATE_PATH)
        .set('Accept-Language', 'en')
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ returnUrl: 'https://evil.example/callback' }));
      expect(untrusted.status).toBe(400);
      expect(untrusted.body.error.code).toBe('VALIDATION_FAILED');
      expect(untrusted.body.error.details[0].field).toBe('returnUrl');
      expect(untrusted.body.error.details[0].reason).toMatch(/origin is not allowed/i);

      const napas = await request(app)
        .post(INITIATE_PATH)
        .set('Accept-Language', 'en')
        .set('Idempotency-Key', IDEMPOTENCY_KEY)
        .send(initiateBody({ paymentMethod: 'NAPAS_ATM' }));
      expect(napas.status).toBe(200);
      const napasUrl = new URL(napas.body.data.paymentUrl as string);
      expect(napasUrl.searchParams.get('vnp_BankCode')).toBe('VNBANK');
      expect(napasUrl.searchParams.get('vnp_Locale')).toBe('en');

      const card = await request(app)
        .post(INITIATE_PATH)
        .set('Idempotency-Key', SECOND_IDEMPOTENCY_KEY)
        .send(initiateBody({ paymentMethod: 'CARD_INTL' }));
      expect(card.status).toBe(200);
      const cardUrl = new URL(card.body.data.paymentUrl as string);
      expect(cardUrl.searchParams.get('vnp_BankCode')).toBe('INTCARD');
    });
  });

  describe('POST /api/v1/webhooks/payments/{gateway}', () => {
    it('marks a PENDING_PAYMENT booking PAID_PENDING_TICKET, records payment, audits and emits ticket event once', async () => {
      const payment = seedPayment();
      const payload = buildIpnPayload(payment);
      let observedPaymentStatusDuringEvent: PaymentStatus | null = null;
      const unsubscribeExtra = onTicketIssueRequested(() => {
        observedPaymentStatusDuringEvent = payments[0]?.status ?? null;
      });

      const response = await request(app).post(WEBHOOK_POST_PATH).send(payload);
      unsubscribeExtra();

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toEqual({
        received: true,
        transactionRef: payment.transactionRef,
        bookingStatus: BookingStatus.PAID_PENDING_TICKET,
      });

      expect(payments[0]).toMatchObject({
        status: PaymentStatus.SUCCESS,
        gatewayTransId: '14012345',
        paidAt: FIXED_NOW,
        rawCallback: expect.objectContaining({
          vnp_TxnRef: payment.transactionRef,
          vnp_Amount: '203000000',
          vnp_ResponseCode: '00',
        }),
      });
      expect(booking?.status).toBe(BookingStatus.PAID_PENDING_TICKET);
      expect(observedPaymentStatusDuringEvent).toBe(PaymentStatus.SUCCESS);
      expect(ticketEvents).toHaveLength(1);
      expect(ticketEvents[0]).toEqual({
        bookingId: 90012,
        pnrCode: 'VX8K9P',
        paymentId: payment.id,
        transactionRef: payment.transactionRef,
        paidAt: FIXED_NOW.toISOString(),
      });

      expect(audits.map((audit) => audit.action)).toEqual([
        'PAYMENT_SUCCESS',
        'BOOKING_STATUS_CHANGED',
      ]);
      expect(audits[0]).toMatchObject({
        entityName: 'payments',
        entityId: payment.id,
        oldValues: { status: PaymentStatus.PENDING },
        newValues: expect.objectContaining({
          status: PaymentStatus.SUCCESS,
          bookingId: 90012,
          transactionRef: payment.transactionRef,
        }),
      });
      expect(audits[1]).toMatchObject({
        entityName: 'bookings',
        entityId: 90012,
        oldValues: { status: BookingStatus.PENDING_PAYMENT },
        newValues: expect.objectContaining({
          status: BookingStatus.PAID_PENDING_TICKET,
          paymentId: payment.id,
        }),
      });
    });

    it('is idempotent: duplicate IPN returns 200, updates nothing and emits no second event', async () => {
      const payment = seedPayment();
      const payload = buildIpnPayload(payment);
      const updatePaymentSpy = vi.spyOn(paymentRepository, 'updateWhere');

      const first = await request(app).post(WEBHOOK_POST_PATH).send(payload);
      const second = await request(app).post(WEBHOOK_POST_PATH).send(payload);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body.data).toEqual({
        received: true,
        transactionRef: payment.transactionRef,
        bookingStatus: BookingStatus.PAID_PENDING_TICKET,
      });
      expect(updatePaymentSpy).toHaveBeenCalledTimes(1);
      expect(audits.filter((audit) => audit.action === 'PAYMENT_SUCCESS')).toHaveLength(1);
      expect(ticketEvents).toHaveLength(1);
      expect(payments.filter((row) => row.status === PaymentStatus.SUCCESS)).toHaveLength(1);
    });

    it('transitions an EXPIRED booking to LATE_PAYMENT without emitting a ticket event (BR-13)', async () => {
      booking = createBookingRow({ status: BookingStatus.EXPIRED });
      const payment = seedPayment();

      const response = await request(app)
        .post(WEBHOOK_POST_PATH)
        .send(buildIpnPayload(payment));

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        received: true,
        transactionRef: payment.transactionRef,
        bookingStatus: BookingStatus.LATE_PAYMENT,
      });
      expect(payments[0]?.status).toBe(PaymentStatus.SUCCESS);
      expect(booking?.status).toBe(BookingStatus.LATE_PAYMENT);
      expect(ticketEvents).toHaveLength(0);
      expect(audits.map((audit) => audit.action)).toEqual([
        'PAYMENT_SUCCESS',
        'BOOKING_STATUS_CHANGED',
      ]);
      expect(audits[1]).toMatchObject({
        entityName: 'bookings',
        oldValues: { status: BookingStatus.EXPIRED },
        newValues: expect.objectContaining({ status: BookingStatus.LATE_PAYMENT }),
      });
    });

    it('keeps booking PENDING_PAYMENT and marks payment FAILED when VNPay response code is not 00', async () => {
      const payment = seedPayment();
      const failedPayload = buildIpnPayload(payment, {
        vnp_ResponseCode: '24',
        vnp_TransactionStatus: '02',
      });

      const response = await request(app).post(WEBHOOK_POST_PATH).send(failedPayload);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        received: true,
        transactionRef: payment.transactionRef,
        bookingStatus: BookingStatus.PENDING_PAYMENT,
      });
      expect(payments[0]).toMatchObject({
        status: PaymentStatus.FAILED,
        paidAt: null,
        gatewayTransId: '14012345',
      });
      expect(booking?.status).toBe(BookingStatus.PENDING_PAYMENT);
      expect(ticketEvents).toHaveLength(0);
      expect(audits.map((audit) => audit.action)).toEqual(['PAYMENT_FAILED']);

      const duplicate = await request(app).post(WEBHOOK_POST_PATH).send(failedPayload);
      expect(duplicate.status).toBe(200);
      expect(audits.map((audit) => audit.action)).toEqual(['PAYMENT_FAILED']);
    });

    it('rejects invalid signature with 401 UNAUTHORIZED and mutates nothing', async () => {
      const payment = seedPayment();
      const tampered = buildIpnPayload(payment, {}, 'wrong-secret');
      const response = await request(app).post(WEBHOOK_POST_PATH).send(tampered);

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(payments[0]?.status).toBe(PaymentStatus.PENDING);
      expect(booking?.status).toBe(BookingStatus.PENDING_PAYMENT);
      expect(ticketEvents).toHaveLength(0);
      expect(audits).toHaveLength(0);
    });

    it('rejects missing payload fields with 400 VALIDATION_FAILED', async () => {
      const response = await request(app).post(WEBHOOK_POST_PATH).send({});

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      const fields = response.body.error.details.map((detail: { field?: string }) => detail.field);
      expect(fields).toEqual(
        expect.arrayContaining(['vnp_TxnRef', 'vnp_Amount', 'vnp_ResponseCode', 'vnp_SecureHash']),
      );
      expect(payments).toHaveLength(0);
    });

    it('rejects amount mismatch, unknown transaction refs and unsupported gateways', async () => {
      const payment = seedPayment();
      const wrongAmount = buildIpnPayload(payment, { vnp_Amount: '202999900' });
      const amountResponse = await request(app).post(WEBHOOK_POST_PATH).send(wrongAmount);
      expect(amountResponse.status).toBe(400);
      expect(amountResponse.body.error.code).toBe('VALIDATION_FAILED');
      expect(amountResponse.body.error.details[0].field).toBe('vnp_Amount');
      expect(payments[0]?.status).toBe(PaymentStatus.PENDING);

      const unknown = buildIpnPayload(payment, { vnp_TxnRef: 'UNKNOWN-REF' });
      const unknownResponse = await request(app).post(WEBHOOK_POST_PATH).send(unknown);
      expect(unknownResponse.status).toBe(400);
      expect(unknownResponse.body.error.details[0].field).toBe('vnp_TxnRef');

      const momoResponse = await request(app)
        .post('/api/v1/webhooks/payments/momo')
        .send(buildIpnPayload(payment));
      expect(momoResponse.status).toBe(400);
      expect(momoResponse.body.error.code).toBe('VALIDATION_FAILED');
      expect(momoResponse.body.error.details[0].field).toBe('gateway');
    });

    it('rejects mismatched payment.amount even when callback matches booking.grandTotal', async () => {
      booking = createBookingRow({ grandTotal: '1800000.00' });
      const payment = seedPayment({ amount: '2030000.00' });

      const response = await request(app)
        .post(WEBHOOK_POST_PATH)
        .send(buildIpnPayload(payment, { vnp_Amount: '180000000' }));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      expect(response.body.error.details[0].field).toBe('vnp_Amount');
      expect(payments[0]?.status).toBe(PaymentStatus.PENDING);
      expect(booking?.status).toBe(BookingStatus.PENDING_PAYMENT);
      expect(ticketEvents).toHaveLength(0);
    });

    it('treats vnp_ResponseCode=00 with non-00 vnp_TransactionStatus as FAILED and does not ticket', async () => {
      const payment = seedPayment();
      const response = await request(app)
        .post(WEBHOOK_POST_PATH)
        .send(
          buildIpnPayload(payment, {
            vnp_ResponseCode: '00',
            vnp_TransactionStatus: '02',
          }),
        );

      expect(response.status).toBe(200);
      expect(response.body.data.bookingStatus).toBe(BookingStatus.PENDING_PAYMENT);
      expect(payments[0]?.status).toBe(PaymentStatus.FAILED);
      expect(ticketEvents).toHaveLength(0);
      expect(audits[0]).toMatchObject({
        action: 'PAYMENT_FAILED',
        newValues: expect.objectContaining({
          responseCode: '00',
          transactionStatus: '02',
        }),
      });
    });

    it('rejects vnp_TmnCode mismatch with 401 UNAUTHORIZED', async () => {
      const payment = seedPayment();
      const response = await request(app)
        .post(WEBHOOK_POST_PATH)
        .send(buildIpnPayload(payment, { vnp_TmnCode: 'OTHER_TMN' }));

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHORIZED');
      expect(payments[0]?.status).toBe(PaymentStatus.PENDING);
      expect(ticketEvents).toHaveLength(0);
    });
  });

  describe('GET /api/v1/webhooks/payments/vnpay (VNPay IPN v2.1.0)', () => {
    it('processes a valid IPN and responds HTTP 200 with RspCode 00', async () => {
      const payment = seedPayment();
      const payload = buildIpnPayload(payment);

      const response = await request(app).get(WEBHOOK_GET_PATH).query(payload);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ RspCode: '00', Message: 'Confirm Success' });
      expect(payments[0]?.status).toBe(PaymentStatus.SUCCESS);
      expect(booking?.status).toBe(BookingStatus.PAID_PENDING_TICKET);
      expect(ticketEvents).toHaveLength(1);
    });

    it('is idempotent for duplicate GET IPN and returns HTTP 200 with RspCode 02', async () => {
      const payment = seedPayment();
      const payload = buildIpnPayload(payment);

      const first = await request(app).get(WEBHOOK_GET_PATH).query(payload);
      const second = await request(app).get(WEBHOOK_GET_PATH).query(payload);

      expect(first.status).toBe(200);
      expect(first.body).toEqual({ RspCode: '00', Message: 'Confirm Success' });
      expect(second.status).toBe(200);
      expect(second.body).toEqual({ RspCode: '02', Message: 'Order already confirmed' });
      expect(ticketEvents).toHaveLength(1);
      expect(audits.filter((audit) => audit.action === 'PAYMENT_SUCCESS')).toHaveLength(1);
    });

    it('returns HTTP 200 RspCode 97 for invalid signature (no mutation)', async () => {
      const payment = seedPayment();
      const payload = buildIpnPayload(payment, {}, 'wrong-secret');

      const response = await request(app).get(WEBHOOK_GET_PATH).query(payload);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ RspCode: '97', Message: 'Invalid signature' });
      expect(payments[0]?.status).toBe(PaymentStatus.PENDING);
      expect(booking?.status).toBe(BookingStatus.PENDING_PAYMENT);
      expect(ticketEvents).toHaveLength(0);
    });

    it('returns HTTP 200 RspCode 99/01/04 for missing fields, unknown order and invalid amount', async () => {
      const payment = seedPayment();

      const missing = await request(app).get(WEBHOOK_GET_PATH).query({ vnp_TxnRef: 'ONLY' });
      expect(missing.status).toBe(200);
      expect(missing.body).toEqual({ RspCode: '99', Message: 'Input data required' });

      const unknown = await request(app)
        .get(WEBHOOK_GET_PATH)
        .query(buildIpnPayload(payment, { vnp_TxnRef: 'UNKNOWN-REF' }));
      expect(unknown.status).toBe(200);
      expect(unknown.body).toEqual({ RspCode: '01', Message: 'Order not found' });

      const wrongAmount = await request(app)
        .get(WEBHOOK_GET_PATH)
        .query(buildIpnPayload(payment, { vnp_Amount: '202999900' }));
      expect(wrongAmount.status).toBe(200);
      expect(wrongAmount.body).toEqual({ RspCode: '04', Message: 'Invalid amount' });
      expect(payments[0]?.status).toBe(PaymentStatus.PENDING);
    });

    it('transitions EXPIRED booking to LATE_PAYMENT via GET IPN without ticketing', async () => {
      booking = createBookingRow({ status: BookingStatus.EXPIRED });
      const payment = seedPayment();

      const response = await request(app)
        .get(WEBHOOK_GET_PATH)
        .query(buildIpnPayload(payment));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ RspCode: '00', Message: 'Confirm Success' });
      expect(booking?.status).toBe(BookingStatus.LATE_PAYMENT);
      expect(ticketEvents).toHaveLength(0);
    });

    it('accepts GET IPN containing empty query parameters signed per VNPay v2.1.0', async () => {
      const payment = seedPayment();
      const payload = buildIpnPayload(payment, {
        vnp_ResponseCode: '24',
        vnp_TransactionStatus: '02',
        vnp_BankTranNo: '',
      });

      const response = await request(app).get(WEBHOOK_GET_PATH).query(payload);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ RspCode: '00', Message: 'Confirm Success' });
      expect(payments[0]?.status).toBe(PaymentStatus.FAILED);
      expect(booking?.status).toBe(BookingStatus.PENDING_PAYMENT);
      expect(ticketEvents).toHaveLength(0);

      // Subsequent SUCCESS callback on an already-finalized FAILED payment returns RspCode 02.
      const retrySuccess = await request(app)
        .get(WEBHOOK_GET_PATH)
        .query(buildIpnPayload(payment, { vnp_ResponseCode: '00', vnp_TransactionStatus: '00' }));
      expect(retrySuccess.status).toBe(200);
      expect(retrySuccess.body).toEqual({ RspCode: '02', Message: 'Order already confirmed' });
      expect(payments[0]?.status).toBe(PaymentStatus.FAILED);
      expect(ticketEvents).toHaveLength(0);
    });

    it('returns HTTP 200 RspCode 99 when an unexpected database error occurs on GET IPN', async () => {
      const payment = seedPayment();
      vi.mocked(paymentRepository.findByTransactionRef).mockRejectedValueOnce(
        new Error('DB connection lost'),
      );

      const response = await request(app)
        .get(WEBHOOK_GET_PATH)
        .query(buildIpnPayload(payment));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ RspCode: '99', Message: 'Unknown error' });
    });
  });
});
