import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  type Airport,
  airportRepository,
  CabinClass,
  type Flight,
  type FlightFareClass,
  flightRepository,
  FlightStatus,
} from '../../src/database/index.js';
import {
  loadMvpPricingConfigFromEnv,
  PROVISIONAL_MVP_PRICING_POLICY,
} from '../../src/modules/flight/flight-pricing.config.js';

function makeAirport(overrides: Partial<Airport>): Airport {
  return {
    id: 1,
    codeIata: 'SGN',
    cityName: 'Hồ Chí Minh',
    airportName: 'Tân Sơn Nhất',
    countryCode: 'VN',
    timezone: 'Asia/Ho_Chi_Minh',
    ...overrides,
  } as Airport;
}

function makeFareClass(overrides: Partial<FlightFareClass>): FlightFareClass {
  return {
    id: 100,
    flightId: 10,
    cabinClass: CabinClass.ECONOMY,
    classCode: 'ECO_LITE',
    fareFamilyName: 'Eco Lite',
    isPopular: false,
    baseFare: '1450000.00',
    taxAmount: '440000.00',
    surcharge: '140000.00',
    carryOnKg: 7,
    checkedBaggageKg: 0,
    seatSelectionFree: false,
    refundable: false,
    exchangeable: true,
    refundFee: '0.00',
    exchangeFee: '450000.00',
    seatsCapacity: 50,
    seatsAvailable: 10,
    version: 0,
    ...overrides,
  } as FlightFareClass;
}

function makeFlight(overrides: Partial<Flight>): Flight {
  return {
    id: 10,
    flightNumber: 'VN214',
    airlineId: 1,
    aircraftId: 1,
    departureAirportId: 1,
    arrivalAirportId: 2,
    departureTerminal: 'T1',
    arrivalTerminal: 'T1',
    departureTime: new Date('2026-12-25T05:30:00.000Z'), // 12:30 +07 (AFTERNOON)
    arrivalTime: new Date('2026-12-25T07:40:00.000Z'), // 130m
    status: FlightStatus.ON_TIME,
    delayMinutes: 0,
    airline: { id: 1, codeIata: 'VN', name: 'Vietnam Airlines', logoUrl: null, isActive: true },
    aircraft: { id: 1, modelName: 'Airbus A321' },
    fareClasses: [makeFareClass({})],
    ...overrides,
  } as unknown as Flight;
}

describe('POST /api/v1/public/flights/search', () => {
  const sgn = makeAirport({ id: 1, codeIata: 'SGN', countryCode: 'VN', timezone: 'Asia/Ho_Chi_Minh' });
  const han = makeAirport({ id: 2, codeIata: 'HAN', cityName: 'Hà Nội', airportName: 'Nội Bài', countryCode: 'VN', timezone: 'Asia/Ho_Chi_Minh' });
  const sin = makeAirport({ id: 3, codeIata: 'SIN', cityName: 'Singapore', airportName: 'Changi', countryCode: 'SG', timezone: 'Asia/Singapore' });

  const fixedNow = new Date('2026-12-25T02:00:00.000Z'); // 09:00 +07

  function buildConfiguredApp() {
    vi.stubEnv('FLIGHT_MVP_SERVICE_FEE_VND', '0');
    return createApp({
      flightPricingConfig: loadMvpPricingConfigFromEnv(process.env),
    });
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ now: fixedNow, toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('validates startup pricing config via parseEnv and createApp options (fail-fast)', () => {
    const devBase: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test' };
    delete devBase.FLIGHT_MVP_SERVICE_FEE_VND;
    expect(parseEnv(devBase).FLIGHT_MVP_SERVICE_FEE_VND).toBe('0');

    expect(() => parseEnv({ ...devBase, FLIGHT_MVP_SERVICE_FEE_VND: '-1' })).toThrow();
    expect(() => parseEnv({ ...devBase, FLIGHT_MVP_SERVICE_FEE_VND: '' })).toThrow();

    const prodBase = {
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://fbs-web.vn',
      ENCRYPTION_KEY: 'a'.repeat(64),
      DB_PASSWORD: 'strong-prod-password',
      JWT_ACCESS_SECRET: 'prod-access-secret-value-at-least-32-chars',
      JWT_REFRESH_SECRET: 'prod-refresh-secret-value-at-least-32-chars',
      VNPAY_TMN_CODE: 'PRODTMN01',
      VNPAY_HASH_SECRET: 'prod-vnpay-hash-secret-at-least-32-chars',
    };
    expect(() => parseEnv(prodBase)).toThrow(/FLIGHT_MVP_SERVICE_FEE_VND/);
    expect(parseEnv({ ...prodBase, FLIGHT_MVP_SERVICE_FEE_VND: '0' }).FLIGHT_MVP_SERVICE_FEE_VND).toBe('0');

    expect(() =>
      createApp({
        flightPricingConfig: {
          provisionalPolicyApproved: false,
          serviceFeeVnd: '-1',
          policy: PROVISIONAL_MVP_PRICING_POLICY,
        },
      }),
    ).toThrow();
  });

  it('returns ONE_WAY OpenAPI response with 2 ADT + 1 CHD + 1 INF price breakdown and VI/EN localization', async () => {
    const app = buildConfiguredApp();
    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([makeFlight({})]);

    const body = {
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
      passengers: { adult: 2, child: 1, infant: 1 },
      cabinClass: CabinClass.ECONOMY,
    };

    const viRes = await request(app)
      .post('/api/v1/public/flights/search')
      .set('Accept-Language', 'vi')
      .send(body)
      .expect(200);

    expect(viRes.body.success).toBe(true);
    expect(viRes.body.meta).toEqual(
      expect.objectContaining({
        timestamp: expect.any(String),
        requestId: expect.any(String),
      }),
    );

    const viCard = viRes.body.data.segmentResults[0].flights[0];
    expect(viCard.durationDisplay).toBe('2g 10p');
    expect(viCard.stopSummaryText).toBe('Bay thẳng');
    expect(viCard.fareFamilies[0]).toMatchObject({
      baseFare: 1450000,
      taxAmount: 440000,
      surcharge: 140000,
      serviceFee: 0,
      totalAllInPerAdult: 2030000,
      totalAllInPerChild: 1667500,
      totalAllInPerInfant: 145000,
      totalAllInAllPassengers: 5872500,
      currency: 'VND',
    });

    const enRes = await request(app)
      .post('/api/v1/public/flights/search')
      .set('Accept-Language', 'en')
      .send(body)
      .expect(200);

    const enCard = enRes.body.data.segmentResults[0].flights[0];
    expect(enCard.durationDisplay).toBe('2h 10m');
    expect(enCard.stopSummaryText).toBe('Direct');
  });

  it('handles ROUND_TRIP unequal segment counts with independent pagination and totalElements=max', async () => {
    const app = buildConfiguredApp();
    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);

    const outbound = [
      makeFlight({ id: 1, flightNumber: 'VN101', fareClasses: [makeFareClass({ baseFare: '1400000.00', taxAmount: '0.00', surcharge: '0.00' })] }),
      makeFlight({ id: 2, flightNumber: 'VJ102', fareClasses: [makeFareClass({ baseFare: '1000000.00', taxAmount: '0.00', surcharge: '0.00' })] }),
      makeFlight({ id: 3, flightNumber: 'QH103', fareClasses: [makeFareClass({ baseFare: '1200000.00', taxAmount: '0.00', surcharge: '0.00' })] }),
    ];
    const inbound = [
      makeFlight({
        id: 4,
        flightNumber: 'VN201',
        departureAirportId: 2,
        arrivalAirportId: 1,
        departureTime: new Date('2026-12-28T05:00:00.000Z'),
        arrivalTime: new Date('2026-12-28T07:10:00.000Z'),
        fareClasses: [makeFareClass({ baseFare: '1100000.00', taxAmount: '0.00', surcharge: '0.00' })],
      }),
    ];

    vi.spyOn(flightRepository, 'searchDirectFlights')
      .mockResolvedValueOnce(outbound)
      .mockResolvedValueOnce(inbound);

    const res = await request(app)
      .post('/api/v1/public/flights/search')
      .send({
        tripType: 'ROUND_TRIP',
        segments: [
          { origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' },
          { origin: 'HAN', destination: 'SGN', departDate: '2026-12-28' },
        ],
        passengers: { adult: 1, child: 0, infant: 0 },
        cabinClass: CabinClass.ECONOMY,
        sortBy: 'PRICE_ASC',
        page: 1,
        size: 2,
      })
      .expect(200);

    expect(res.body.data.pagination).toEqual({
      page: 1,
      size: 2,
      totalElements: 3,
      totalPages: 2,
    });
    expect(res.body.data.segmentResults[0].flights.map((f: { primaryFlightNumber: string }) => f.primaryFlightNumber)).toEqual(['VN101']);
    expect(res.body.data.segmentResults[1].flights).toEqual([]);
  });

  it('rejects invalid requests with 400 VALIDATION_FAILED in VI and EN', async () => {
    const app = buildConfiguredApp();

    const sameAirportRes = await request(app)
      .post('/api/v1/public/flights/search')
      .set('Accept-Language', 'en')
      .send({
        tripType: 'ONE_WAY',
        segments: [{ origin: 'SGN', destination: 'SGN', departDate: '2026-12-25' }],
        passengers: { adult: 1, child: 0, infant: 0 },
        cabinClass: CabinClass.ECONOMY,
      })
      .expect(400);

    expect(sameAirportRes.body.success).toBe(false);
    expect(sameAirportRes.body.error.code).toBe('VALIDATION_FAILED');
    expect(sameAirportRes.body.error.message).toBe('Input validation failed.');

    const overLimitRes = await request(app)
      .post('/api/v1/public/flights/search')
      .set('Accept-Language', 'vi')
      .send({
        tripType: 'ONE_WAY',
        segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
        passengers: { adult: 5, child: 5, infant: 0 },
        cabinClass: CabinClass.ECONOMY,
      })
      .expect(400);

    expect(overLimitRes.body.error.code).toBe('VALIDATION_FAILED');
    expect(overLimitRes.body.error.message).toBe('Dữ liệu đầu vào không hợp lệ.');

    const badReturnDateRes = await request(app)
      .post('/api/v1/public/flights/search')
      .send({
        tripType: 'ROUND_TRIP',
        segments: [
          { origin: 'SGN', destination: 'HAN', departDate: '2026-12-28' },
          { origin: 'HAN', destination: 'SGN', departDate: '2026-12-25' },
        ],
        passengers: { adult: 1, child: 0, infant: 0 },
        cabinClass: CabinClass.ECONOMY,
      })
      .expect(400);

    expect(badReturnDateRes.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('enforces 6h international cutoff and seat availability, and returns empty results cleanly', async () => {
    const app = buildConfiguredApp();
    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, sin]);
    vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([
      // 5h30m away -> fails 6h international cutoff
      makeFlight({
        id: 51,
        flightNumber: 'VN651',
        arrivalAirportId: 3,
        departureTime: new Date('2026-12-25T07:30:00.000Z'),
        arrivalTime: new Date('2026-12-25T09:30:00.000Z'),
      }),
      // 6h00m away but only 2 seats when 3 (2 ADT + 1 CHD) needed
      makeFlight({
        id: 52,
        flightNumber: 'VN653',
        arrivalAirportId: 3,
        departureTime: new Date('2026-12-25T08:00:00.000Z'),
        arrivalTime: new Date('2026-12-25T10:00:00.000Z'),
        fareClasses: [makeFareClass({ seatsAvailable: 2 })],
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/search')
      .send({
        tripType: 'ONE_WAY',
        segments: [{ origin: 'SGN', destination: 'SIN', departDate: '2026-12-25' }],
        passengers: { adult: 2, child: 1, infant: 1 },
        cabinClass: CabinClass.ECONOMY,
      })
      .expect(200);

    expect(res.body.data.segmentResults[0].flights).toEqual([]);
    expect(res.body.data.filterAggregations).toEqual({
      stops: { directMinPrice: null, oneStopMinPrice: null, twoPlusStopsMinPrice: null },
      airlines: [],
      priceRange: { min: 0, max: 0 },
    });
    expect(res.body.data.pagination).toEqual({
      page: 0,
      size: 20,
      totalElements: 0,
      totalPages: 0,
    });
  });

  it('applies AND filters while keeping filterAggregations pooled before filters', async () => {
    const app = createApp({
      flightPricingConfig: {
        provisionalPolicyApproved: false,
        serviceFeeVnd: '0',
        policy: PROVISIONAL_MVP_PRICING_POLICY,
      },
    });
    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([
      makeFlight({
        id: 61,
        flightNumber: 'VN101',
        departureTime: new Date('2026-12-25T06:00:00.000Z'), // 13:00 +07 AFTERNOON
        arrivalTime: new Date('2026-12-25T08:10:00.000Z'),
        airline: { id: 1, codeIata: 'VN', name: 'Vietnam Airlines', logoUrl: null, isActive: true } as Flight['airline'],
        fareClasses: [makeFareClass({ baseFare: '1500000.00', taxAmount: '0.00', surcharge: '0.00' })],
      }),
      makeFlight({
        id: 62,
        flightNumber: 'VJ102',
        departureTime: new Date('2026-12-25T06:00:00.000Z'), // 13:00 +07 AFTERNOON
        arrivalTime: new Date('2026-12-25T08:10:00.000Z'),
        airline: { id: 2, codeIata: 'VJ', name: 'Vietjet Air', logoUrl: null, isActive: true } as Flight['airline'],
        fareClasses: [makeFareClass({ baseFare: '900000.00', taxAmount: '0.00', surcharge: '0.00' })],
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/search')
      .send({
        tripType: 'ONE_WAY',
        segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
        passengers: { adult: 1, child: 0, infant: 0 },
        cabinClass: CabinClass.ECONOMY,
        filters: {
          airlineCodes: ['VJ'],
          departureTimeSlots: ['AFTERNOON'],
          priceRange: { min: 800000, max: 1000000 },
        },
      })
      .expect(200);

    expect(res.body.data.filterAggregations.airlines).toHaveLength(2);
    expect(res.body.data.filterAggregations.priceRange).toEqual({ min: 900000, max: 1500000 });
    expect(res.body.data.segmentResults[0].flights.map((f: { primaryFlightNumber: string }) => f.primaryFlightNumber)).toEqual(['VJ102']);
  });
});
