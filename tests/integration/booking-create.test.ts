import type { Transaction } from 'sequelize';
import { UniqueConstraintError } from 'sequelize';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  type Airport,
  auditLogRepository,
  bookingPassengerRepository,
  bookingRepository,
  bookingSegmentRepository,
  CabinClass,
  type Flight,
  type FlightFareClass,
  flightFareClassRepository,
  flightRepository,
  FlightStatus,
  savedPassengerRepository,
  seatInventoryRepository,
  SeatStatus,
  UserRole,
} from '../../src/database/index.js';
import { sequelize } from '../../src/database/sequelize.js';
import { jwtService } from '../../src/modules/auth/jwt.service.js';
import { tokenBlacklistService } from '../../src/modules/auth/token-blacklist.service.js';
import { seatHoldService } from '../../src/modules/booking/booking-seat-hold.service.js';
import { loadMvpPricingConfigFromEnv } from '../../src/modules/flight/flight-pricing.config.js';
import { repriceTokenService } from '../../src/modules/flight/flight-reprice.token.js';

const FIXED_NOW = new Date('2027-02-20T00:00:00.000Z');
const DEPARTURE = new Date('2027-03-01T02:00:00.000Z'); // 09:00 +07
const ARRIVAL = new Date('2027-03-01T04:10:00.000Z');
const SERVICE_FEE_VND = '0';
const TOTAL_AMOUNT = 2030000; // 1450000 base + 440000 tax + 140000 surcharge
const IDEMPOTENCY_KEY = '550e8400-e29b-41d4-a716-446655440000';

function makeAirport(overrides: Partial<Airport>): Airport {
  return {
    id: 1,
    codeIata: 'SGN',
    cityName: 'Ho Chi Minh',
    airportName: 'Tan Son Nhat',
    countryCode: 'VN',
    timezone: 'Asia/Ho_Chi_Minh',
    ...overrides,
  } as Airport;
}

function makeFareClass(overrides: Partial<FlightFareClass> = {}): FlightFareClass {
  return {
    id: 100,
    flightId: 10,
    cabinClass: CabinClass.ECONOMY,
    classCode: 'ECO_STD',
    fareFamilyName: 'Eco Standard',
    isPopular: true,
    baseFare: '1450000.00',
    taxAmount: '440000.00',
    surcharge: '140000.00',
    carryOnKg: 7,
    checkedBaggageKg: 20,
    seatSelectionFree: false,
    refundable: false,
    exchangeable: true,
    refundFee: '0.00',
    exchangeFee: '300000.00',
    seatsCapacity: 50,
    seatsAvailable: 10,
    version: 0,
    ...overrides,
  } as FlightFareClass;
}

function makeFlight(overrides: Record<string, unknown> = {}): Flight {
  return {
    id: 10,
    flightNumber: 'VN214',
    airlineId: 1,
    aircraftId: 1,
    departureAirportId: 1,
    arrivalAirportId: 2,
    departureTerminal: 'T1',
    arrivalTerminal: 'T1',
    departureTime: DEPARTURE,
    arrivalTime: ARRIVAL,
    status: FlightStatus.ON_TIME,
    delayMinutes: 0,
    airline: { id: 1, codeIata: 'VN', name: 'Vietnam Airlines', isActive: true },
    aircraft: { id: 1, modelName: 'Airbus A321', seatCapacity: 180 },
    departureAirport: makeAirport({ id: 1, codeIata: 'SGN' }),
    arrivalAirport: makeAirport({ id: 2, codeIata: 'HAN', cityName: 'Ha Noi', airportName: 'Noi Bai' }),
    fareClasses: [makeFareClass()],
    ...overrides,
  } as unknown as Flight;
}

function signToken(
  passengers: { adult: number; child: number; infant: number },
  totalAmount = TOTAL_AMOUNT,
): string {
  return repriceTokenService.sign({
    segments: [{ flightId: 10, fareClassId: 100 }],
    passengers,
    totalAmount,
    isInternational: false,
    now: FIXED_NOW,
  }).token;
}

function adultPassenger(overrides: Record<string, unknown> = {}) {
  return {
    tempId: 'pax_1',
    type: 'ADT',
    title: 'MR',
    lastName: 'NGUYEN',
    firstName: 'VAN AN',
    dob: '1995-08-15',
    nationality: 'VN',
    ...overrides,
  };
}

function buildBody(
  overrides: Record<string, unknown> = {},
  passengers: Array<Record<string, unknown>> = [adultPassenger()],
) {
  return {
    repriceToken: signToken({ adult: 1, child: 0, infant: 0 }),
    contact: { fullName: 'Nguyen Van An', email: 'an.nguyen@email.com', phone: '0909888684' },
    segments: [{ flightId: 10, fareClassId: 100 }],
    passengers,
    ...overrides,
  };
}

describe('POST /api/v1/public/bookings (BE-10)', () => {
  let bookingStore: Record<string, unknown>;

  function buildApp() {
    vi.stubEnv('FLIGHT_MVP_SERVICE_FEE_VND', SERVICE_FEE_VND);
    return createApp({ flightPricingConfig: loadMvpPricingConfigFromEnv(process.env) });
  }

  function mockDependencies() {
    const transaction = { LOCK: { UPDATE: 'UPDATE' } } as unknown as Transaction;
    vi.spyOn(sequelize, 'transaction').mockImplementation((async (...args: unknown[]) => {
      const callback = args[args.length - 1] as (t: Transaction) => Promise<unknown>;
      return callback(transaction);
    }) as never);

    vi.spyOn(flightRepository, 'findForReprice').mockResolvedValue([makeFlight()]);
    vi.spyOn(flightFareClassRepository, 'findById').mockResolvedValue(makeFareClass() as never);
    vi.spyOn(flightFareClassRepository, 'decrementSeatsAvailable').mockResolvedValue(true);
    vi.spyOn(bookingRepository, 'findByIdempotencyKey').mockResolvedValue(null);
    vi.spyOn(bookingRepository, 'findByBookingCode').mockResolvedValue(null);
    vi.spyOn(bookingRepository, 'create').mockImplementation(async (data: Record<string, unknown>) => {
      bookingStore = {
        totalAncillary: '0.00',
        discountAmount: '0.00',
        ...data,
        id: 90012,
      };
      return bookingStore as never;
    });
    vi.spyOn(bookingSegmentRepository, 'bulkCreate').mockResolvedValue([]);
    vi.spyOn(bookingSegmentRepository, 'findByBookingId').mockImplementation(async () => [
      { id: 1, bookingId: 90012, flightId: 10, fareClassId: 100, segmentOrder: 1 },
    ] as never);
    vi.spyOn(bookingPassengerRepository, 'create').mockResolvedValue({ id: 7001 } as never);
    vi.spyOn(bookingPassengerRepository, 'findByBookingId').mockImplementation(async () => [
      {
        id: 7001,
        passengerType: 'ADT',
        title: 'MR',
        lastName: 'NGUYEN',
        firstName: 'VAN AN',
        dob: '1995-08-15',
        nationality: 'VN',
        documentNumber: null,
        passportExpiry: null,
      },
    ] as never);
    vi.spyOn(auditLogRepository, 'append').mockResolvedValue({} as never);
    vi.spyOn(bookingPassengerRepository, 'countActiveInfantsByFlight').mockResolvedValue(0);
    vi.spyOn(savedPassengerRepository, 'findOne').mockResolvedValue(null);
    vi.spyOn(savedPassengerRepository, 'create').mockResolvedValue({} as never);
    vi.spyOn(seatInventoryRepository, 'findByFlightAndSeat').mockResolvedValue({
      id: 1,
      flightId: 10,
      seatNumber: '12B',
      cabinClass: CabinClass.ECONOMY,
      status: SeatStatus.AVAILABLE,
    } as never);
    vi.spyOn(seatHoldService, 'claimSeats').mockResolvedValue([]);
    vi.spyOn(seatHoldService, 'releaseKeys').mockResolvedValue();
    vi.spyOn(tokenBlacklistService, 'isBlacklisted').mockResolvedValue(false);
    return transaction;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW);
    bookingStore = {};
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns 201 with a PENDING_PAYMENT booking, 6-character PNR and 15-minute TTL', async () => {
    mockDependencies();
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody());

    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toMatchObject({
      bookingId: 90012,
      status: 'PENDING_PAYMENT',
      ttlExpiresAt: '2027-02-20T00:15:00.000Z',
      ttlRemainingSeconds: 900,
      contact: { fullName: 'Nguyen Van An', email: 'an.nguyen@email.com', phone: '0909888684' },
      priceBreakdown: { grandTotal: TOTAL_AMOUNT, currency: 'VND' },
    });
    expect(response.body.data.pnrCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(response.body.data.segments[0]).toMatchObject({ flightId: 10, flightNumber: 'VN214' });

    expect(bookingRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'PENDING_PAYMENT',
        idempotencyKey: IDEMPOTENCY_KEY,
        userId: null,
        ttlExpiresAt: new Date('2027-02-20T00:15:00.000Z'),
        grandTotal: '2030000.00',
      }),
      expect.objectContaining({ transaction: expect.anything() }),
    );
    expect(flightFareClassRepository.decrementSeatsAvailable).toHaveBeenCalledWith(
      100,
      1,
      0,
      expect.anything(),
    );
    expect(auditLogRepository.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'BOOKING_CREATED', entityName: 'bookings', entityId: 90012 }),
      expect.anything(),
    );
  });

  it('rejects a missing Idempotency-Key with 400 VALIDATION_FAILED', async () => {
    mockDependencies();
    const app = buildApp();

    const response = await request(app).post('/api/v1/public/bookings').send(buildBody());

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'Idempotency-Key' }],
    });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('rejects a non-UUIDv4 Idempotency-Key with 400 VALIDATION_FAILED', async () => {
    mockDependencies();
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', 'not-a-uuid')
      .send(buildBody());

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects a 2-year-old booked as INF with 400 PASSENGER_AGE_MISMATCH on details[].field', async () => {
    mockDependencies();
    const app = buildApp();
    const body = buildBody(
      {
        repriceToken: signToken({ adult: 1, child: 0, infant: 1 }),
      },
      [
        adultPassenger(),
        {
          tempId: 'pax_2',
          type: 'INF',
          title: 'MSTR',
          lastName: 'NGUYEN',
          firstName: 'BAO',
          dob: '2025-02-28',
          nationality: 'VN',
          accompanyingAdtTempId: 'pax_1',
        },
      ],
    );

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(body);

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'PASSENGER_AGE_MISMATCH',
      details: [{ field: 'passengers[1].dob' }],
    });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('returns 409 PRICE_CHANGED with a fresh repriceToken when the fare moved', async () => {
    mockDependencies();
    const app = buildApp();
    const body = buildBody({ repriceToken: signToken({ adult: 1, child: 0, infant: 0 }, 1999999) });

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(body);

    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({
      code: 'PRICE_CHANGED',
      repriceChange: {
        oldTotalAmount: 1999999,
        newTotalAmount: TOTAL_AMOUNT,
        priceDifference: 30001,
      },
    });
    expect(typeof response.body.error.repriceChange.newRepriceToken).toBe('string');
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('returns 409 OUT_OF_SEATS and writes nothing when the fare class has no seats left', async () => {
    mockDependencies();
    vi.spyOn(flightFareClassRepository, 'decrementSeatsAvailable').mockResolvedValue(false);
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody());

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('OUT_OF_SEATS');
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('replays the stored booking for a repeated Idempotency-Key without creating a new one', async () => {
    mockDependencies();
    const existing = {
      id: 90012,
      bookingCode: 'VX8K9P',
      status: 'PENDING_PAYMENT',
      ttlExpiresAt: new Date('2027-02-20T00:15:00.000Z'),
      contactFullName: 'Nguyen Van An',
      contactEmail: 'an.nguyen@email.com',
      contactPhone: '0909888684',
      totalBaseFare: '1450000.00',
      totalTax: '580000.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '0.00',
      grandTotal: '2030000.00',
      currency: 'VND',
    };
    vi.spyOn(bookingRepository, 'findByIdempotencyKey').mockResolvedValue(existing as never);
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody());

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ bookingId: 90012, pnrCode: 'VX8K9P' });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('rejects a reused Idempotency-Key whose passenger details differ with 409 IDEMPOTENCY_CONFLICT', async () => {
    mockDependencies();
    vi.spyOn(bookingRepository, 'findByIdempotencyKey').mockResolvedValue({
      id: 90012,
      bookingCode: 'VX8K9P',
      status: 'PENDING_PAYMENT',
      userId: null,
      ttlExpiresAt: new Date('2027-02-20T00:15:00.000Z'),
      contactFullName: 'Nguyen Van An',
      contactEmail: 'an.nguyen@email.com',
      contactPhone: '0909888684',
      totalBaseFare: '1450000.00',
      totalTax: '580000.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '0.00',
      grandTotal: '2030000.00',
      currency: 'VND',
    } as never);
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody({}, [adultPassenger({ firstName: 'MINH' })]));

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('rejects a reused Idempotency-Key from a different owner with 409 IDEMPOTENCY_CONFLICT', async () => {
    mockDependencies();
    vi.spyOn(bookingRepository, 'findByIdempotencyKey').mockResolvedValue({
      id: 90012,
      bookingCode: 'VX8K9P',
      status: 'PENDING_PAYMENT',
      userId: 42,
      ttlExpiresAt: new Date('2027-02-20T00:15:00.000Z'),
      contactFullName: 'Nguyen Van An',
      contactEmail: 'an.nguyen@email.com',
      contactPhone: '0909888684',
      totalBaseFare: '1450000.00',
      totalTax: '580000.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '0.00',
      grandTotal: '2030000.00',
      currency: 'VND',
    } as never);
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody());

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('rejects promoCode with 400 VALIDATION_FAILED instead of silently ignoring it', async () => {
    mockDependencies();
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody({ promoCode: 'SANVE300' }));

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'promoCode' }],
    });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('rejects non-empty ancillaries with 400 VALIDATION_FAILED', async () => {
    mockDependencies();
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody({ ancillaries: [{ ancillaryCode: 'BAG_20KG' }] }));

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'ancillaries' }],
    });
  });

  it('maps a concurrent duplicate Idempotency-Key insert to 409 IDEMPOTENCY_CONFLICT without releasing seat holds', async () => {
    mockDependencies();
    vi.spyOn(seatHoldService, 'claimSeats').mockResolvedValue(['seat_hold:10:12B']);
    vi.spyOn(bookingRepository, 'create').mockRejectedValue(
      new UniqueConstraintError({
        message: "Duplicate entry 'x' for key 'bookings.idempotency_key'",
        fields: { idempotency_key: IDEMPOTENCY_KEY },
      }),
    );
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody({
          sessionId: 'sess_1',
          seatSelections: [{ flightId: 10, passengerTempId: 'pax_1', seatNumber: '12B' }],
        }),
      );

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(seatHoldService.releaseKeys).not.toHaveBeenCalled();
  });

  it('accepts 9 ADT + 1 INF under BR-03 and links INF to ADT even when INF appears first', async () => {
    mockDependencies();
    const adults = Array.from({ length: 9 }, (_, i) =>
      adultPassenger({ tempId: `adt_${i + 1}`, firstName: `AN ${String.fromCharCode(65 + i)}` }),
    );
    const infant = {
      tempId: 'inf_1',
      type: 'INF',
      title: 'MSTR',
      lastName: 'NGUYEN',
      firstName: 'BAO',
      dob: '2026-12-01',
      nationality: 'VN',
      accompanyingAdtTempId: 'adt_1',
    };
    const token = repriceTokenService.sign({
      segments: [{ flightId: 10, fareClassId: 100 }],
      passengers: { adult: 9, child: 0, infant: 1 },
      totalAmount: 9 * TOTAL_AMOUNT + 145000, // default MVP INF = 10% baseFare = 145000
      isInternational: false,
      now: FIXED_NOW,
    }).token;
    let nextPaxId = 7001;
    const createdPassengers: Array<Record<string, unknown>> = [];
    vi.spyOn(bookingPassengerRepository, 'create').mockImplementation(async (data) => {
      const id = nextPaxId;
      nextPaxId += 1;
      createdPassengers.push({ ...(data as Record<string, unknown>), id });
      return { id } as never;
    });
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(buildBody({ repriceToken: token }, [infant, ...adults]));

    expect(response.status).toBe(201);
    const insertedAdt = createdPassengers.find((p) => p.passengerType === 'ADT' && p.firstName === 'AN A');
    const insertedInf = createdPassengers.find((p) => p.passengerType === 'INF');
    expect(insertedAdt).toBeDefined();
    expect(insertedInf?.accompanyingAdtId).toBe(insertedAdt?.id);
  });

  it('attaches userId for authenticated members and replays when MySQL returns BIGINT userId as string', async () => {
    mockDependencies();
    const accessToken = jwtService.signAccessToken({
      id: 42,
      email: 'an.nguyen@email.com',
      role: UserRole.MEMBER,
    });
    const existing = {
      id: '90012',
      bookingCode: 'VX8K9P',
      status: 'PENDING_PAYMENT',
      userId: '42', // mysql2 returns BIGINT UNSIGNED as string
      ttlExpiresAt: new Date('2027-02-20T00:15:00.000Z'),
      contactFullName: 'Nguyen Van An',
      contactEmail: 'an.nguyen@email.com',
      contactPhone: '0909888684',
      totalBaseFare: '1450000.00',
      totalTax: '580000.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '0.00',
      grandTotal: '2030000.00',
      currency: 'VND',
    };
    vi.spyOn(bookingRepository, 'findByIdempotencyKey').mockResolvedValue(existing as never);
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(buildBody());

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ bookingId: 90012, pnrCode: 'VX8K9P' });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('rejects authenticated member replay when MySQL string userId belongs to another user', async () => {
    mockDependencies();
    const accessToken = jwtService.signAccessToken({
      id: 42,
      email: 'an.nguyen@email.com',
      role: UserRole.MEMBER,
    });
    vi.spyOn(bookingRepository, 'findByIdempotencyKey').mockResolvedValue({
      id: '90012',
      bookingCode: 'VX8K9P',
      status: 'PENDING_PAYMENT',
      userId: '99',
      ttlExpiresAt: new Date('2027-02-20T00:15:00.000Z'),
      contactFullName: 'Nguyen Van An',
      contactEmail: 'an.nguyen@email.com',
      contactPhone: '0909888684',
      totalBaseFare: '1450000.00',
      totalTax: '580000.00',
      totalServiceFee: '0.00',
      totalAncillary: '0.00',
      discountAmount: '0.00',
      grandTotal: '2030000.00',
      currency: 'VND',
    } as never);
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(buildBody());

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('saves passenger to profile when authenticated and skips duplicates', async () => {
    mockDependencies();
    const accessToken = jwtService.signAccessToken({
      id: 42,
      email: 'an.nguyen@email.com',
      role: UserRole.MEMBER,
    });
    vi.spyOn(savedPassengerRepository, 'findOne')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 5 } as never);
    const app = buildApp();

    const body = buildBody(
      { repriceToken: signToken({ adult: 2, child: 0, infant: 0 }, 2 * TOTAL_AMOUNT) },
      [
        adultPassenger({ tempId: 'pax_1', saveToProfile: true }),
        adultPassenger({ tempId: 'pax_2', firstName: 'THI BINH', title: 'MS', saveToProfile: true }),
      ],
    );

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body);

    expect(response.status).toBe(201);
    expect(bookingRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 42 }),
      expect.anything(),
    );
    expect(savedPassengerRepository.create).toHaveBeenCalledTimes(1);
    expect(savedPassengerRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 42, firstName: 'VAN AN', lastName: 'NGUYEN' }),
      expect.anything(),
    );
  });

  it('claims seats using X-Session-Id header, normalizes seatNumber, and releases holds on DB failure', async () => {
    mockDependencies();
    vi.spyOn(seatHoldService, 'claimSeats').mockResolvedValue(['seat_hold:10:12B']);
    vi.spyOn(bookingRepository, 'create').mockRejectedValue(new Error('DB write failed'));
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .set('X-Session-Id', '  sess_header_1  ')
      .send(
        buildBody({
          seatSelections: [{ flightId: 10, passengerTempId: 'pax_1', seatNumber: '12b' }],
        }),
      );

    expect(response.status).toBe(500);
    expect(seatHoldService.claimSeats).toHaveBeenCalledWith(
      [{ flightId: 10, seatNumber: '12B' }],
      'sess_header_1',
    );
    expect(seatHoldService.releaseKeys).toHaveBeenCalledWith(
      ['seat_hold:10:12B'],
      'sess_header_1',
    );
  });

  it('rejects duplicate seats, seat for INF, missing or BOOKED seat inventory, and oversized X-Session-Id', async () => {
    mockDependencies();
    const app = buildApp();

    const dupSeat = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody(
          {
            repriceToken: signToken({ adult: 2, child: 0, infant: 0 }, 2 * TOTAL_AMOUNT),
            sessionId: 'sess_1',
            seatSelections: [
              { flightId: 10, passengerTempId: 'pax_1', seatNumber: '12b' },
              { flightId: 10, passengerTempId: 'pax_2', seatNumber: '12B' },
            ],
          },
          [
            adultPassenger({ tempId: 'pax_1' }),
            adultPassenger({ tempId: 'pax_2', firstName: 'BINH' }),
          ],
        ),
      );
    expect(dupSeat.status).toBe(400);
    expect(dupSeat.body.error.details[0]?.field).toBe('seatSelections[1].seatNumber');

    const infSeat = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody(
          {
            repriceToken: signToken({ adult: 1, child: 0, infant: 1 }, TOTAL_AMOUNT + 145000),
            sessionId: 'sess_1',
            seatSelections: [{ flightId: 10, passengerTempId: 'pax_2', seatNumber: '12B' }],
          },
          [
            adultPassenger(),
            {
              tempId: 'pax_2',
              type: 'INF',
              title: 'MSTR',
              lastName: 'NGUYEN',
              firstName: 'BAO',
              dob: '2026-12-01',
              nationality: 'VN',
              accompanyingAdtTempId: 'pax_1',
            },
          ],
        ),
      );
    expect(infSeat.status).toBe(400);
    expect(infSeat.body.error.details[0]?.field).toBe('seatSelections[0].passengerTempId');

    const multiSeat = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody({
          sessionId: 'sess_1',
          seatSelections: [
            { flightId: 10, passengerTempId: 'pax_1', seatNumber: '12A' },
            { flightId: 10, passengerTempId: 'pax_1', seatNumber: '12B' },
          ],
        }),
      );
    expect(multiSeat.status).toBe(400);
    expect(multiSeat.body.error.details[0]?.field).toBe('seatSelections[1].seatNumber');

    vi.spyOn(seatInventoryRepository, 'findByFlightAndSeat').mockResolvedValueOnce(null);
    const missingSeat = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody({
          sessionId: 'sess_1',
          seatSelections: [{ flightId: 10, passengerTempId: 'pax_1', seatNumber: '99Z' }],
        }),
      );
    expect(missingSeat.status).toBe(400);

    vi.spyOn(seatInventoryRepository, 'findByFlightAndSeat').mockResolvedValueOnce({
      id: 1,
      flightId: 10,
      seatNumber: '12B',
      status: SeatStatus.BOOKED,
    } as never);
    const bookedSeat = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody({
          sessionId: 'sess_1',
          seatSelections: [{ flightId: 10, passengerTempId: 'pax_1', seatNumber: '12B' }],
        }),
      );
    expect(bookedSeat.status).toBe(409);
    expect(bookedSeat.body.error.code).toBe('SEAT_ALREADY_LOCKED');

    vi.spyOn(seatInventoryRepository, 'findByFlightAndSeat').mockResolvedValueOnce({
      id: 2,
      flightId: 10,
      seatNumber: '1A',
      cabinClass: CabinClass.BUSINESS,
      status: SeatStatus.AVAILABLE,
    } as never);
    const wrongCabinSeat = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody({
          sessionId: 'sess_1',
          seatSelections: [{ flightId: 10, passengerTempId: 'pax_1', seatNumber: '1A' }],
        }),
      );
    expect(wrongCabinSeat.status).toBe(400);
    expect(wrongCabinSeat.body.error.details[0]?.field).toBe('seatSelections[0].seatNumber');

    const longSessionHeader = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .set('X-Session-Id', 's'.repeat(65))
      .send(buildBody());
    expect(longSessionHeader.status).toBe(400);
    expect(longSessionHeader.body.error.details[0]?.field).toBe('X-Session-Id');
  });

  it('rejects BR-02 when active infants plus booking infants exceed 10% aircraft capacity', async () => {
    mockDependencies();
    vi.spyOn(bookingPassengerRepository, 'countActiveInfantsByFlight').mockResolvedValue(18); // 10% of 180
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody(
          { repriceToken: signToken({ adult: 1, child: 0, infant: 1 }, TOTAL_AMOUNT + 145000) },
          [
            adultPassenger(),
            {
              tempId: 'pax_2',
              type: 'INF',
              title: 'MSTR',
              lastName: 'NGUYEN',
              firstName: 'BAO',
              dob: '2026-12-01',
              nationality: 'VN',
              accompanyingAdtTempId: 'pax_1',
            },
          ],
        ),
      );

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'passengers' }],
    });
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('returns 409 PRICE_CHANGED and releases Redis holds if fare changes between quote and FOR UPDATE lock', async () => {
    mockDependencies();
    vi.spyOn(seatHoldService, 'claimSeats').mockResolvedValue(['seat_hold:10:12B']);
    vi.spyOn(flightFareClassRepository, 'findById').mockResolvedValue(
      makeFareClass({ baseFare: '1600000.00' }) as never,
    );
    vi.spyOn(flightRepository, 'findForReprice')
      .mockResolvedValueOnce([makeFlight()])
      .mockResolvedValueOnce([makeFlight({ fareClasses: [makeFareClass({ baseFare: '1600000.00' })] })]);
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody({
          sessionId: 'sess_1',
          seatSelections: [{ flightId: 10, passengerTempId: 'pax_1', seatNumber: '12B' }],
        }),
      );

    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({
      code: 'PRICE_CHANGED',
      repriceChange: {
        oldTotalAmount: TOTAL_AMOUNT,
        newTotalAmount: TOTAL_AMOUNT + 150000,
        priceDifference: 150000,
      },
    });
    expect(seatHoldService.releaseKeys).toHaveBeenCalledWith(['seat_hold:10:12B'], 'sess_1');
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('locks multi-segment fare classes in ascending (flightId, fareClassId) order and enforces BR-07 on international flights', async () => {
    mockDependencies();
    const flight20 = makeFlight({
      id: 20,
      flightNumber: 'VN651',
      departureTime: new Date('2027-03-01T02:00:00.000Z'),
      arrivalTime: new Date('2027-03-01T05:00:00.000Z'),
      arrivalAirport: makeAirport({
        id: 3,
        codeIata: 'SIN',
        cityName: 'Singapore',
        airportName: 'Changi',
        countryCode: 'SG',
        timezone: 'Asia/Singapore',
      }),
      fareClasses: [makeFareClass({ id: 200, flightId: 20 })],
    });
    const flight10 = makeFlight({
      id: 10,
      flightNumber: 'VN650',
      departureTime: new Date('2027-03-05T02:00:00.000Z'),
      arrivalTime: new Date('2027-03-05T05:00:00.000Z'),
      departureAirport: makeAirport({
        id: 3,
        codeIata: 'SIN',
        cityName: 'Singapore',
        airportName: 'Changi',
        countryCode: 'SG',
        timezone: 'Asia/Singapore',
      }),
      arrivalAirport: makeAirport({ id: 1, codeIata: 'SGN' }),
      fareClasses: [makeFareClass({ id: 100, flightId: 10 })],
    });
    vi.spyOn(flightRepository, 'findForReprice').mockResolvedValue([flight20, flight10]);
    const lockedIds: number[] = [];
    vi.spyOn(flightFareClassRepository, 'findById').mockImplementation(async (id) => {
      lockedIds.push(Number(id));
      return makeFareClass({ id: Number(id), flightId: Number(id) === 100 ? 10 : 20 }) as never;
    });
    const token = repriceTokenService.sign({
      segments: [
        { flightId: 20, fareClassId: 200 },
        { flightId: 10, fareClassId: 100 },
      ],
      passengers: { adult: 1, child: 0, infant: 0 },
      totalAmount: 2 * TOTAL_AMOUNT,
      isInternational: true,
      now: FIXED_NOW,
    }).token;
    const app = buildApp();

    const response = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', IDEMPOTENCY_KEY)
      .send(
        buildBody(
          {
            repriceToken: token,
            segments: [
              { flightId: 20, fareClassId: 200 },
              { flightId: 10, fareClassId: 100 },
            ],
          },
          [
            adultPassenger({
              documentNumber: 'C1234567',
              passportExpiry: '2027-09-05',
            }),
          ],
        ),
      );

    expect(response.status).toBe(201);
    expect(lockedIds).toEqual([100, 200]);
    expect(bookingSegmentRepository.bulkCreate).toHaveBeenCalledWith(
      [
        expect.objectContaining({ flightId: 20, fareClassId: 200, segmentOrder: 1 }),
        expect.objectContaining({ flightId: 10, fareClassId: 100, segmentOrder: 2 }),
      ],
      expect.anything(),
    );
  });
});
