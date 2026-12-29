import { randomUUID } from 'node:crypto';
import { Op, QueryTypes, Transaction } from 'sequelize';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { closeRedis, redis } from '../../src/config/redis.js';
import {
  Aircraft,
  Airline,
  Airport,
  AncillaryType,
  AuditLog,
  Booking,
  BookingAncillary,
  BookingPassenger,
  BookingSegment,
  BookingStatus,
  CabinClass,
  DiscountType,
  Flight,
  FlightFareClass,
  FlightStatus,
  PassengerGender,
  PassengerType,
  Promotion,
  SeatInventory,
  SeatStatus,
  SeatType,
} from '../../src/database/index.js';
import { sequelize } from '../../src/database/sequelize.js';
import {
  BookingExpirationJob,
  BOOKING_EXPIRATION_LOCK_KEY,
} from '../../src/modules/booking/booking-expiration.job.js';

// Real MySQL 8 + Redis run. Enable with RUN_DB_TESTS=1 against a disposable database
// whose name contains "test" (never the development database).
const runDbTests = process.env.RUN_DB_TESTS === '1';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function bookingCode(): string {
  return randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
}

describe.skipIf(!runDbTests)('BookingExpirationJob against MySQL and Redis (BE-11)', () => {
  let testNow: Date;
  let promotionId: number | undefined;
  let flightIds: number[] = [];
  let fareClassIds: number[] = [];
  let seatInventoryIds: number[] = [];
  let bookingIds: number[] = [];
  let segmentIds: number[] = [];
  let passengerIds: number[] = [];
  let ancillaryIds: number[] = [];
  let expiredBookingId: number;
  let activeBookingId: number;
  let fare1Id: number;
  let fare2Id: number;
  let seat12AId: number;
  let seat12BId: number;
  let seat12CId: number;

  beforeAll(async () => {
    if (!env.DB_NAME.includes('test')) {
      throw new Error(`Refusing to run destructive DB tests on database "${env.DB_NAME}"`);
    }

    await redis.del(BOOKING_EXPIRATION_LOCK_KEY);

    const [airline, aircraft, departureAirport, arrivalAirport] = await Promise.all([
      Airline.findOne(),
      Aircraft.findOne(),
      Airport.findOne({ where: { codeIata: 'SGN' } }),
      Airport.findOne({ where: { codeIata: 'HAN' } }),
    ]);
    if (!airline || !aircraft || !departureAirport || !arrivalAirport) {
      throw new Error('Run migrations and seeders 0001-0002 before the MySQL expiration tests');
    }

    testNow = new Date();
    const departureTime = new Date(Math.ceil((Date.now() + 10 * DAY_MS) / HOUR_MS) * HOUR_MS);
    const flight1 = await Flight.create({
      flightNumber: `E1${Math.floor(Math.random() * 900 + 100)}`,
      airlineId: airline.id,
      aircraftId: aircraft.id,
      departureAirportId: departureAirport.id,
      arrivalAirportId: arrivalAirport.id,
      departureTime,
      arrivalTime: new Date(departureTime.getTime() + 2 * HOUR_MS),
      serviceDate: departureTime.toISOString().slice(0, 10),
      status: FlightStatus.ON_TIME,
    });
    const flight2 = await Flight.create({
      flightNumber: `E2${Math.floor(Math.random() * 900 + 100)}`,
      airlineId: airline.id,
      aircraftId: aircraft.id,
      departureAirportId: departureAirport.id,
      arrivalAirportId: arrivalAirport.id,
      departureTime: new Date(departureTime.getTime() + 3 * HOUR_MS),
      arrivalTime: new Date(departureTime.getTime() + 5 * HOUR_MS),
      serviceDate: departureTime.toISOString().slice(0, 10),
      status: FlightStatus.ON_TIME,
    });
    flightIds = [Number(flight1.id), Number(flight2.id)];

    const fare1 = await FlightFareClass.create({
      flightId: flight1.id,
      cabinClass: CabinClass.ECONOMY,
      classCode: 'ECO_STD',
      fareFamilyName: 'Eco Standard',
      baseFare: '1450000.00',
      taxAmount: '440000.00',
      surcharge: '140000.00',
      seatsCapacity: 10,
      seatsAvailable: 6,
      version: 0,
    });
    const fare2 = await FlightFareClass.create({
      flightId: flight2.id,
      cabinClass: CabinClass.ECONOMY,
      classCode: 'ECO_STD',
      fareFamilyName: 'Eco Standard',
      baseFare: '1450000.00',
      taxAmount: '440000.00',
      surcharge: '140000.00',
      seatsCapacity: 10,
      seatsAvailable: 7,
      version: 0,
    });
    fare1Id = Number(fare1.id);
    fare2Id = Number(fare2.id);
    fareClassIds = [fare1Id, fare2Id];

    const [seat12A, seat12B, seat12C] = await Promise.all([
      SeatInventory.create({
        flightId: flight1.id,
        seatNumber: '12A',
        cabinClass: CabinClass.ECONOMY,
        seatType: SeatType.STANDARD,
        extraFee: '0.00',
        status: SeatStatus.LOCKED,
        version: 4,
      }),
      SeatInventory.create({
        flightId: flight2.id,
        seatNumber: '12B',
        cabinClass: CabinClass.ECONOMY,
        seatType: SeatType.STANDARD,
        extraFee: '0.00',
        status: SeatStatus.LOCKED,
        version: 7,
      }),
      SeatInventory.create({
        flightId: flight1.id,
        seatNumber: '12C',
        cabinClass: CabinClass.ECONOMY,
        seatType: SeatType.STANDARD,
        extraFee: '0.00',
        status: SeatStatus.LOCKED,
        version: 2,
      }),
    ]);
    seat12AId = Number(seat12A.id);
    seat12BId = Number(seat12B.id);
    seat12CId = Number(seat12C.id);
    seatInventoryIds = [seat12AId, seat12BId, seat12CId];

    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const promotion = await Promotion.create({
      code: `BE11${suffix}`,
      discountType: DiscountType.FIXED,
      discountValue: '50000.00',
      minOrderValue: '0.00',
      usageLimit: 5,
      usedCount: 2,
      startDate: new Date(Date.now() - DAY_MS),
      endDate: new Date(Date.now() + DAY_MS),
      isActive: true,
    });
    promotionId = Number(promotion.id);

    const expiredBooking = await Booking.create({
      bookingCode: bookingCode(),
      userId: null,
      promotionId: promotion.id,
      contactFullName: 'NGUYEN VAN AN',
      contactEmail: 'be11-expired@example.com',
      contactPhone: '0909888684',
      status: BookingStatus.PENDING_PAYMENT,
      totalBaseFare: '4350000.00',
      totalTax: '0.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '50000.00',
      grandTotal: '4300000.00',
      currency: 'VND',
      idempotencyKey: randomUUID(),
      ttlExpiresAt: new Date(testNow.getTime() - 60_000),
    });
    const activeBooking = await Booking.create({
      bookingCode: bookingCode(),
      userId: null,
      promotionId: null,
      contactFullName: 'TRAN THI BINH',
      contactEmail: 'be11-active@example.com',
      contactPhone: '0909888685',
      status: BookingStatus.PENDING_PAYMENT,
      totalBaseFare: '1450000.00',
      totalTax: '580000.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '0.00',
      grandTotal: '2030000.00',
      currency: 'VND',
      idempotencyKey: randomUUID(),
      ttlExpiresAt: new Date(testNow.getTime() + 10 * 60_000),
    });
    expiredBookingId = Number(expiredBooking.id);
    activeBookingId = Number(activeBooking.id);
    bookingIds = [expiredBookingId, activeBookingId];

    const segExp1 = await BookingSegment.create({
      bookingId: expiredBooking.id,
      flightId: flight1.id,
      fareClassId: fare1.id,
      segmentOrder: 1,
    });
    const segExp2 = await BookingSegment.create({
      bookingId: expiredBooking.id,
      flightId: flight2.id,
      fareClassId: fare2.id,
      segmentOrder: 2,
    });
    const segActive = await BookingSegment.create({
      bookingId: activeBooking.id,
      flightId: flight1.id,
      fareClassId: fare1.id,
      segmentOrder: 1,
    });
    segmentIds = [Number(segExp1.id), Number(segExp2.id), Number(segActive.id)];

    const paxAdult1 = await BookingPassenger.create({
      bookingId: expiredBooking.id,
      passengerType: PassengerType.ADT,
      title: 'MR',
      lastName: 'NGUYEN',
      firstName: 'VAN AN',
      dob: '1990-01-01',
      gender: PassengerGender.MALE,
      nationality: 'VN',
    });
    const paxAdult2 = await BookingPassenger.create({
      bookingId: expiredBooking.id,
      passengerType: PassengerType.ADT,
      title: 'MS',
      lastName: 'NGUYEN',
      firstName: 'THI BINH',
      dob: '1992-02-02',
      gender: PassengerGender.FEMALE,
      nationality: 'VN',
    });
    const paxChild = await BookingPassenger.create({
      bookingId: expiredBooking.id,
      passengerType: PassengerType.CHD,
      title: 'MSTR',
      lastName: 'NGUYEN',
      firstName: 'VAN CUONG',
      dob: '2018-03-03',
      gender: PassengerGender.MALE,
      nationality: 'VN',
    });
    const paxInfant = await BookingPassenger.create({
      bookingId: expiredBooking.id,
      passengerType: PassengerType.INF,
      title: 'MSTR',
      lastName: 'NGUYEN',
      firstName: 'VAN DUNG',
      dob: '2026-01-01',
      gender: PassengerGender.MALE,
      nationality: 'VN',
      accompanyingAdtId: paxAdult1.id,
    });
    const paxActive = await BookingPassenger.create({
      bookingId: activeBooking.id,
      passengerType: PassengerType.ADT,
      title: 'MR',
      lastName: 'TRAN',
      firstName: 'VAN MINH',
      dob: '1991-04-04',
      gender: PassengerGender.MALE,
      nationality: 'VN',
    });
    passengerIds = [
      Number(paxAdult1.id),
      Number(paxAdult2.id),
      Number(paxChild.id),
      Number(paxInfant.id),
      Number(paxActive.id),
    ];

    const [anc1, anc2, anc3] = await Promise.all([
      BookingAncillary.create({
        bookingPassengerId: paxAdult1.id,
        bookingSegmentId: segExp1.id,
        ancillaryType: AncillaryType.SEAT,
        ancillaryCode: 'SEAT',
        amount: '0.00',
        details: { seatNumber: '12A' },
      }),
      BookingAncillary.create({
        bookingPassengerId: paxAdult2.id,
        bookingSegmentId: segExp2.id,
        ancillaryType: AncillaryType.SEAT,
        ancillaryCode: 'SEAT',
        amount: '0.00',
        details: { seatNumber: '12B' },
      }),
      BookingAncillary.create({
        bookingPassengerId: paxActive.id,
        bookingSegmentId: segActive.id,
        ancillaryType: AncillaryType.SEAT,
        ancillaryCode: 'SEAT',
        amount: '0.00',
        details: { seatNumber: '12C' },
      }),
    ]);
    ancillaryIds = [Number(anc1.id), Number(anc2.id), Number(anc3.id)];
  }, 60_000);

  afterAll(async () => {
    try {
      await redis.del(BOOKING_EXPIRATION_LOCK_KEY);
      if (bookingIds.length > 0) {
        await AuditLog.destroy({
          where: { entityName: 'bookings', entityId: { [Op.in]: bookingIds } },
        });
        await BookingAncillary.destroy({ where: { id: { [Op.in]: ancillaryIds } } });
        await BookingPassenger.update(
          { accompanyingAdtId: null },
          { where: { bookingId: { [Op.in]: bookingIds } } },
        );
        await BookingPassenger.destroy({ where: { id: { [Op.in]: passengerIds } } });
        await BookingSegment.destroy({ where: { id: { [Op.in]: segmentIds } } });
        await Booking.destroy({ where: { id: { [Op.in]: bookingIds } } });
      }
      if (seatInventoryIds.length > 0) {
        await SeatInventory.destroy({ where: { id: { [Op.in]: seatInventoryIds } } });
      }
      if (fareClassIds.length > 0) {
        await FlightFareClass.destroy({ where: { id: { [Op.in]: fareClassIds } } });
      }
      if (flightIds.length > 0) {
        await Flight.destroy({ where: { id: { [Op.in]: flightIds } } });
      }
      if (promotionId !== undefined) {
        await Promotion.destroy({ where: { id: promotionId } });
      }
    } finally {
      await closeRedis();
    }
  }, 60_000);

  it('skips overlapping runs when another instance owns job_lock:booking_expiration without deleting it', async () => {
    await redis.set(BOOKING_EXPIRATION_LOCK_KEY, 'other-instance', 'PX', 5000);
    const job = new BookingExpirationJob({ clock: () => testNow });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: false, expiredCount: 0, failedCount: 0 });
    expect(await redis.get(BOOKING_EXPIRATION_LOCK_KEY)).toBe('other-instance');

    const rows = await sequelize.query<{ status: string }>(
      'SELECT status FROM bookings WHERE id = :id',
      { replacements: { id: expiredBookingId }, type: QueryTypes.SELECT },
    );
    expect(rows[0]?.status).toBe(BookingStatus.PENDING_PAYMENT);
    await redis.del(BOOKING_EXPIRATION_LOCK_KEY);
  });

  it('skips an overdue booking currently row-locked by another transaction (FOR UPDATE SKIP LOCKED) without blocking', async () => {
    const startedAt = Date.now();
    await sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (ipnTx) => {
        await sequelize.query('SELECT id FROM bookings WHERE id = :id FOR UPDATE', {
          replacements: { id: expiredBookingId },
          type: QueryTypes.SELECT,
          transaction: ipnTx,
        });

        const job = new BookingExpirationJob({ clock: () => testNow });
        const result = await job.runOnce();

        expect(result.lockAcquired).toBe(true);
        expect(result.failedCount).toBe(0);
      },
    );

    // Must not wait for innodb_lock_wait_timeout (default 50s).
    expect(Date.now() - startedAt).toBeLessThan(5000);
    const stillPending = await Booking.findByPk(expiredBookingId);
    expect(stillPending?.status).toBe(BookingStatus.PENDING_PAYMENT);
  });

  it('expires an overdue booking atomically, restores seats, releases its locked seats, decrements promotion and appends audit', async () => {
    const job = new BookingExpirationJob({ clock: () => testNow });

    const result = await job.runOnce();

    expect(result.lockAcquired).toBe(true);
    expect(result.failedCount).toBe(0);
    expect(result.expiredCount).toBeGreaterThanOrEqual(1);

    const [expired, active, fare1, fare2, seat12A, seat12B, seat12C, promotion, audits] =
      await Promise.all([
        Booking.findByPk(expiredBookingId),
        Booking.findByPk(activeBookingId),
        FlightFareClass.findByPk(fare1Id),
        FlightFareClass.findByPk(fare2Id),
        SeatInventory.findByPk(seat12AId),
        SeatInventory.findByPk(seat12BId),
        SeatInventory.findByPk(seat12CId),
        Promotion.findByPk(promotionId as number),
        AuditLog.findAll({
          where: {
            entityName: 'bookings',
            entityId: expiredBookingId,
            action: 'BOOKING_STATUS_CHANGED',
          },
        }),
      ]);

    expect(expired?.status).toBe(BookingStatus.EXPIRED);
    expect(active?.status).toBe(BookingStatus.PENDING_PAYMENT);
    expect(fare1?.seatsAvailable).toBe(9);
    expect(fare2?.seatsAvailable).toBe(10);
    expect(seat12A?.status).toBe(SeatStatus.AVAILABLE);
    expect(seat12A?.version).toBe(5);
    expect(seat12B?.status).toBe(SeatStatus.AVAILABLE);
    expect(seat12B?.version).toBe(8);
    expect(seat12C?.status).toBe(SeatStatus.LOCKED);
    expect(seat12C?.version).toBe(2);
    expect(promotion?.usedCount).toBe(1);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      userId: null,
      action: 'BOOKING_STATUS_CHANGED',
      entityName: 'bookings',
      entityId: expiredBookingId,
      oldValues: { status: BookingStatus.PENDING_PAYMENT },
      newValues: { status: BookingStatus.EXPIRED },
      ipAddress: null,
    });
    expect(await redis.get(BOOKING_EXPIRATION_LOCK_KEY)).toBeNull();
  });

  it('is idempotent on a second run and does not release seats or restore inventory twice', async () => {
    const job = new BookingExpirationJob({ clock: () => testNow });

    const result = await job.runOnce();

    expect(result.lockAcquired).toBe(true);
    expect(result.failedCount).toBe(0);

    const [expired, fare1, fare2, seat12A, seat12B, promotion, auditCount] =
      await Promise.all([
        Booking.findByPk(expiredBookingId),
        FlightFareClass.findByPk(fare1Id),
        FlightFareClass.findByPk(fare2Id),
        SeatInventory.findByPk(seat12AId),
        SeatInventory.findByPk(seat12BId),
        Promotion.findByPk(promotionId as number),
        AuditLog.count({
          where: {
            entityName: 'bookings',
            entityId: expiredBookingId,
            action: 'BOOKING_STATUS_CHANGED',
          },
        }),
      ]);

    expect(expired?.status).toBe(BookingStatus.EXPIRED);
    expect(fare1?.seatsAvailable).toBe(9);
    expect(fare2?.seatsAvailable).toBe(10);
    expect(seat12A?.version).toBe(5);
    expect(seat12B?.version).toBe(8);
    expect(promotion?.usedCount).toBe(1);
    expect(auditCount).toBe(1);
  });
});
