import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  type Airport,
  CabinClass,
  type Flight,
  type FlightFareClass,
  flightRepository,
  FlightStatus,
} from '../../src/database/index.js';
import { loadMvpPricingConfigFromEnv } from '../../src/modules/flight/flight-pricing.config.js';
import { repriceTokenService } from '../../src/modules/flight/flight-reprice.token.js';
import type { RepriceTokenPayload } from '../../src/modules/flight/flight-reprice.token.js';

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

function makeFareClass(overrides: Partial<FlightFareClass>): FlightFareClass {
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

function makeFlight(overrides: Partial<Flight> & Record<string, unknown> = {}): Flight {
  const dep = makeAirport({ id: 1, codeIata: 'SGN' });
  const arr = makeAirport({
    id: 2,
    codeIata: 'HAN',
    cityName: 'Ha Noi',
    airportName: 'Noi Bai',
  });
  return {
    id: 10,
    flightNumber: 'VN214',
    airlineId: 1,
    aircraftId: 1,
    departureAirportId: 1,
    arrivalAirportId: 2,
    departureTerminal: 'T1',
    arrivalTerminal: 'T1',
    departureTime: new Date('2026-12-25T05:30:00.000Z'), // 12:30 +07
    arrivalTime: new Date('2026-12-25T07:40:00.000Z'),
    status: FlightStatus.ON_TIME,
    delayMinutes: 0,
    airline: {
      id: 1,
      codeIata: 'VN',
      name: 'Vietnam Airlines',
      logoUrl: null,
      isActive: true,
    },
    aircraft: { id: 1, modelName: 'Airbus A321' },
    departureAirport: dep,
    arrivalAirport: arr,
    fareClasses: [makeFareClass({})],
    ...overrides,
  } as unknown as Flight;
}

function makeInternationalAirport(): Airport {
  return makeAirport({
    id: 3,
    codeIata: 'SIN',
    cityName: 'Singapore',
    airportName: 'Changi',
    countryCode: 'SG',
    timezone: 'Asia/Singapore',
  });
}

describe('POST /api/v1/public/flights/reprice (BE-09)', () => {
  const fixedNow = new Date('2026-12-25T02:00:00.000Z');
  const expectedExpiresAt = new Date(fixedNow.getTime() + 15 * 60 * 1000).toISOString();

  function buildApp(serviceFeeVnd = '0') {
    vi.stubEnv('FLIGHT_MVP_SERVICE_FEE_VND', serviceFeeVnd);
    return createApp({
      flightPricingConfig: loadMvpPricingConfigFromEnv(process.env),
    });
  }

  function mockFlights(flights: Flight[]) {
    const byId = new Map<number, Flight>();
    for (const flight of flights) {
      byId.set(Number(flight.id), flight);
    }
    return vi
      .spyOn(flightRepository, 'findForReprice')
      .mockImplementation(async (flightIds: number[], fareClassIds: number[]) => {
        const result: Flight[] = [];
        for (const flightId of flightIds) {
          const flight = byId.get(Number(flightId));
          if (!flight) {
            continue;
          }
          const selectedFareClasses = (flight.fareClasses ?? []).filter((fareClass) =>
            fareClassIds.includes(Number(fareClass.id)),
          );
          result.push({ ...flight, fareClasses: selectedFareClasses } as Flight);
        }
        return result;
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

  it('returns 200 RepriceData with breakdown and signed 15-minute repriceToken when price is unchanged', async () => {
    const app = buildApp('0');
    mockFlights([makeFlight({})]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'vi')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1, child: 0, infant: 0 },
      })
      .expect(200);

    expect(res.body).toMatchObject({
      success: true,
      data: {
        expiresAt: expectedExpiresAt,
        priceChanged: false,
        isInternational: false,
        segments: [
          {
            flightId: 10,
            fareClassId: 100,
            fareFamilyName: 'Eco Standard',
            flightNumber: 'VN214',
            airlineCode: 'VN',
            airlineName: 'Vietnam Airlines',
            aircraftModel: 'Airbus A321',
            seatsAvailable: 10,
            departure: {
              airportCode: 'SGN',
              cityName: 'Ho Chi Minh',
              airportName: 'Tan Son Nhat',
              terminal: 'T1',
              localDateTime: '2026-12-25T12:30:00+07:00',
              utcDateTime: '2026-12-25T05:30:00.000Z',
              displayTime: '12:30',
              displayDate: 'T6, 25/12/2026',
              dayOffset: 0,
            },
            arrival: {
              airportCode: 'HAN',
              cityName: 'Ha Noi',
              airportName: 'Noi Bai',
              terminal: 'T1',
              localDateTime: '2026-12-25T14:40:00+07:00',
              displayTime: '14:40',
              dayOffset: 0,
            },
          },
        ],
        priceBreakdown: {
          totalBaseFare: 1450000,
          totalTaxAndSurcharge: 580000,
          totalServiceFee: 0,
          totalAllInAmount: 2030000,
          currency: 'VND',
          passengerBreakdown: [
            {
              passengerType: 'ADT',
              count: 1,
              unitBaseFare: 1450000,
              unitTaxAndSurcharge: 580000,
              unitTotalAllIn: 2030000,
            },
          ],
        },
      },
      meta: {
        timestamp: expect.any(String),
        requestId: expect.any(String),
      },
    });
    expect(typeof res.body.data.repriceToken).toBe('string');

    const decoded = jwt.decode(res.body.data.repriceToken) as RepriceTokenPayload;
    expect(decoded).toMatchObject({
      type: 'reprice',
      flightId: 10,
      fareClassId: 100,
      passengers: { adult: 1, child: 0, infant: 0 },
      totalAmount: 2030000,
      isInternational: false,
    });
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
    expect(new Date((decoded.exp ?? 0) * 1000).toISOString()).toBe(expectedExpiresAt);
    expect(repriceTokenService.verify(res.body.data.repriceToken).flightId).toBe(10);
  });

  it('returns 200 with per-type breakdown for 2 ADT + 1 CHD + 1 INF, international flag, and service fee', async () => {
    const app = buildApp('60000');
    const sin = makeInternationalAirport();
    mockFlights([
      makeFlight({
        arrivalAirport: sin,
        departureTime: new Date('2026-12-25T08:30:00.000Z'), // 6h30 after fixedNow (>= 6h BR-04)
        arrivalTime: new Date('2026-12-25T11:00:00.000Z'),
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'en')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 6052500 },
        ],
        passengers: { adult: 2, child: 1, infant: 1 },
      })
      .expect(200);

    expect(res.body.data.isInternational).toBe(true);
    expect(res.body.data.priceBreakdown).toEqual({
      totalBaseFare: 4132500,
      totalTaxAndSurcharge: 1740000,
      totalServiceFee: 180000,
      totalAllInAmount: 6052500,
      currency: 'VND',
      passengerBreakdown: [
        {
          passengerType: 'ADT',
          count: 2,
          unitBaseFare: 1450000,
          unitTaxAndSurcharge: 640000,
          unitTotalAllIn: 2090000,
        },
        {
          passengerType: 'CHD',
          count: 1,
          unitBaseFare: 1087500,
          unitTaxAndSurcharge: 640000,
          unitTotalAllIn: 1727500,
        },
        {
          passengerType: 'INF',
          count: 1,
          unitBaseFare: 145000,
          unitTaxAndSurcharge: 0,
          unitTotalAllIn: 145000,
        },
      ],
    });
    for (const item of res.body.data.priceBreakdown.passengerBreakdown) {
      expect(item.unitBaseFare + item.unitTaxAndSurcharge).toBe(item.unitTotalAllIn);
    }
    expect(res.body.data.segments[0].arrival).toMatchObject({
      airportCode: 'SIN',
      localDateTime: '2026-12-25T19:00:00+08:00',
      displayDate: 'Fri, 25/12/2026',
    });

    const decoded = jwt.decode(res.body.data.repriceToken) as RepriceTokenPayload;
    expect(decoded).toMatchObject({
      passengers: { adult: 2, child: 1, infant: 1 },
      totalAmount: 6052500,
      isInternational: true,
    });
  });

  it('checks seats_available >= ADT + CHD (infants do not consume seats)', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        fareClasses: [makeFareClass({ seatsAvailable: 1 })],
      }),
    ]);

    const okRes = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2175000 },
        ],
        passengers: { adult: 1, child: 0, infant: 1 },
      })
      .expect(200);
    expect(okRes.body.data.priceBreakdown.passengerBreakdown).toEqual([
      {
        passengerType: 'ADT',
        count: 1,
        unitBaseFare: 1450000,
        unitTaxAndSurcharge: 580000,
        unitTotalAllIn: 2030000,
      },
      {
        passengerType: 'INF',
        count: 1,
        unitBaseFare: 145000,
        unitTaxAndSurcharge: 0,
        unitTotalAllIn: 145000,
      },
    ]);

    const outRes = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2175000 },
        ],
        passengers: { adult: 2, child: 0, infant: 0 },
      })
      .expect(409);
    expect(outRes.body).toMatchObject({
      success: false,
      error: { code: 'OUT_OF_SEATS' },
    });
  });

  it('returns 409 OUT_OF_SEATS without repriceChange and takes precedence over price changes', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        fareClasses: [makeFareClass({ seatsAvailable: 2 })],
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'vi')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 123 },
        ],
        passengers: { adult: 2, child: 1, infant: 0 },
      })
      .expect(409);

    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'OUT_OF_SEATS',
        message: 'Chuyến bay hoặc hạng vé đã hết chỗ.',
      },
      meta: {
        timestamp: expect.any(String),
        requestId: expect.any(String),
      },
    });
    expect(res.body.error.repriceChange).toBeUndefined();
    expect(res.body.data).toBeUndefined();
  });

  it('returns 409 PRICE_CHANGED with old/new totals, difference, and newRepriceToken when DB price increased', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        fareClasses: [
          makeFareClass({ baseFare: '1600000.00', taxAmount: '220000.00', surcharge: '70000.00' }),
        ],
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'en')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 1690000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(409);

    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'PRICE_CHANGED',
        message: 'Flight fare has changed. Please review and confirm the new price.',
        repriceChange: {
          oldTotalAmount: 1690000,
          newTotalAmount: 1890000,
          priceDifference: 200000,
          expiresAt: expectedExpiresAt,
          newRepriceToken: expect.any(String),
        },
      },
      meta: {
        timestamp: expect.any(String),
        requestId: expect.any(String),
      },
    });
    expect(res.body.data).toBeUndefined();

    const decoded = jwt.decode(res.body.error.repriceChange.newRepriceToken) as RepriceTokenPayload;
    expect(decoded).toMatchObject({
      type: 'reprice',
      flightId: 10,
      fareClassId: 100,
      passengers: { adult: 1, child: 0, infant: 0 },
      totalAmount: 1890000,
      isInternational: false,
    });
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
  });

  it('returns 409 PRICE_CHANGED with a negative priceDifference when DB price drops', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        fareClasses: [
          makeFareClass({ baseFare: '1300000.00', taxAmount: '250000.00', surcharge: '140000.00' }),
        ],
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'vi')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 1890000 },
        ],
        passengers: { adult: 1, child: 0, infant: 0 },
      })
      .expect(409);

    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'PRICE_CHANGED',
        message: 'Giá vé đã thay đổi. Vui lòng xác nhận lại giá mới.',
        repriceChange: {
          oldTotalAmount: 1890000,
          newTotalAmount: 1690000,
          priceDifference: -200000,
        },
      },
    });
  });

  it('recomputes multi-segment itineraries, queries findForReprice once, and signs all segments', async () => {
    const app = buildApp('0');
    const han = makeAirport({
      id: 2,
      codeIata: 'HAN',
      cityName: 'Ha Noi',
      airportName: 'Noi Bai',
    });
    const sin = makeInternationalAirport();
    const flight10 = makeFlight({});
    const flight11 = makeFlight({
      id: 11,
      flightNumber: 'VN661',
      departureAirportId: 2,
      arrivalAirportId: 3,
      departureAirport: han,
      arrivalAirport: sin,
      departureTerminal: 'T2',
      arrivalTerminal: 'T1',
      departureTime: new Date('2026-12-26T01:00:00.000Z'),
      arrivalTime: new Date('2026-12-26T05:30:00.000Z'),
      fareClasses: [
        makeFareClass({
          id: 200,
          flightId: 11,
          baseFare: '1800000.00',
          taxAmount: '500000.00',
          surcharge: '200000.00',
        }),
      ],
    });
    const findForRepriceSpy = mockFlights([flight10, flight11]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
          { flightId: 11, fareClassId: 200, quotedTotalAmount: 2500000 },
        ],
        passengers: { adult: 1, child: 0, infant: 0 },
      })
      .expect(200);

    expect(findForRepriceSpy).toHaveBeenCalledTimes(1);
    expect(findForRepriceSpy.mock.calls[0]?.slice(0, 2)).toEqual([
      [10, 11],
      [100, 200],
    ]);
    expect(res.body.data.isInternational).toBe(true);
    expect(res.body.data.segments).toHaveLength(2);
    expect(res.body.data.segments[1]).toMatchObject({
      flightId: 11,
      fareClassId: 200,
      flightNumber: 'VN661',
      departure: { airportCode: 'HAN', terminal: 'T2' },
      arrival: { airportCode: 'SIN', terminal: 'T1' },
    });
    expect(res.body.data.priceBreakdown).toEqual({
      totalBaseFare: 3250000,
      totalTaxAndSurcharge: 1280000,
      totalServiceFee: 0,
      totalAllInAmount: 4530000,
      currency: 'VND',
      passengerBreakdown: [
        {
          passengerType: 'ADT',
          count: 1,
          unitBaseFare: 3250000,
          unitTaxAndSurcharge: 1280000,
          unitTotalAllIn: 4530000,
        },
      ],
    });

    const decoded = jwt.decode(res.body.data.repriceToken) as RepriceTokenPayload;
    expect(decoded).toMatchObject({
      flightId: 10,
      fareClassId: 100,
      segments: [
        { flightId: 10, fareClassId: 100 },
        { flightId: 11, fareClassId: 200 },
      ],
      totalAmount: 4530000,
      isInternational: true,
    });
  });

  it('returns 409 PRICE_CHANGED when the sum of quotedTotalAmount differs from the DB total', async () => {
    const app = buildApp('0');
    const flight10 = makeFlight({});
    const flight11 = makeFlight({
      id: 11,
      fareClasses: [
        makeFareClass({
          id: 200,
          flightId: 11,
          baseFare: '1800000.00',
          taxAmount: '500000.00',
          surcharge: '200000.00',
        }),
      ],
    });
    mockFlights([flight10, flight11]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
          { flightId: 11, fareClassId: 200, quotedTotalAmount: 2400000 },
        ],
        passengers: { adult: 1, child: 0, infant: 0 },
      })
      .expect(409);

    expect(res.body.error).toMatchObject({
      code: 'PRICE_CHANGED',
      repriceChange: {
        oldTotalAmount: 4430000,
        newTotalAmount: 4530000,
        priceDifference: 100000,
      },
    });
  });

  it('rejects a fractional quotedTotalAmount mismatch instead of rounding it to 200 OK', async () => {
    const app = buildApp('0');
    mockFlights([makeFlight({})]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000.4 },
        ],
        passengers: { adult: 1, child: 0, infant: 0 },
      })
      .expect(409);

    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'PRICE_CHANGED',
        repriceChange: {
          newTotalAmount: 2030000,
          newRepriceToken: expect.any(String),
        },
      },
    });
    const decoded = jwt.decode(res.body.error.repriceChange.newRepriceToken) as RepriceTokenPayload;
    expect(decoded.totalAmount).toBe(2030000);
  });

  it('returns 400 VALIDATION_FAILED for malformed request bodies', async () => {
    const app = buildApp('0');
    mockFlights([makeFlight({})]);

    const emptySegments = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(emptySegments.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Dữ liệu đầu vào không hợp lệ.',
      },
    });
    expect(emptySegments.body.error.details[0]).toMatchObject({
      field: 'selectedSegments',
    });

    const badPassengers = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'en')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1, child: 0, infant: 2 },
      })
      .expect(400);
    expect(badPassengers.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Input validation failed.',
      },
    });
    expect(badPassengers.body.error.details[0]).toMatchObject({ field: 'passengers.infant' });

    const negativeQuoted = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: -1 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(negativeQuoted.body.error.code).toBe('VALIDATION_FAILED');

    const unsafeQuoted = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          {
            flightId: 10,
            fareClassId: 100,
            quotedTotalAmount: Number.MAX_SAFE_INTEGER + 1,
          },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(unsafeQuoted.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: expect.arrayContaining([
        expect.objectContaining({ field: 'selectedSegments.0.quotedTotalAmount' }),
      ]),
    });
  });

  it('rejects duplicate flightId across selectedSegments at selectedSegments.1.flightId', async () => {
    const app = buildApp('0');
    mockFlights([makeFlight({})]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
          { flightId: 10, fareClassId: 101, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);

    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: [
          expect.objectContaining({
            field: 'selectedSegments.1.flightId',
          }),
        ],
      },
    });
  });

  it('enforces domestic BR-04 cutoff boundaries (2h59 fails, 3h00 passes)', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        id: 20,
        departureTime: new Date('2026-12-25T04:59:00.000Z'), // 2h59 after fixedNow
        arrivalTime: new Date('2026-12-25T07:09:00.000Z'),
      }),
      makeFlight({
        id: 21,
        departureTime: new Date('2026-12-25T05:00:00.000Z'), // exactly 3h
        arrivalTime: new Date('2026-12-25T07:10:00.000Z'),
      }),
    ]);

    const failRes = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'vi')
      .send({
        selectedSegments: [
          { flightId: 20, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(failRes.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: [
          {
            field: 'selectedSegments.0.flightId',
            reason: 'Chuyến bay 20 đã quá thời gian ngừng bán 3 giờ trước giờ khởi hành (BR-04).',
          },
        ],
      },
    });

    const passRes = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 21, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(200);
    expect(passRes.body.success).toBe(true);
  });

  it('enforces international BR-04 cutoff boundaries (5h59 fails, 6h00 passes)', async () => {
    const app = buildApp('0');
    const sin = makeInternationalAirport();
    mockFlights([
      makeFlight({
        id: 22,
        arrivalAirport: sin,
        departureTime: new Date('2026-12-25T07:59:00.000Z'), // 5h59 after fixedNow
        arrivalTime: new Date('2026-12-25T10:00:00.000Z'),
      }),
      makeFlight({
        id: 23,
        arrivalAirport: sin,
        departureTime: new Date('2026-12-25T08:00:00.000Z'), // exactly 6h
        arrivalTime: new Date('2026-12-25T10:00:00.000Z'),
      }),
    ]);

    const failRes = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'en')
      .send({
        selectedSegments: [
          { flightId: 22, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(failRes.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: [
          {
            field: 'selectedSegments.0.flightId',
            reason: 'Flight 22 is past the 6h sales cutoff before departure (BR-04).',
          },
        ],
      },
    });

    const passRes = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 23, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(200);
    expect(passRes.body.success).toBe(true);
  });

  it('rejects a flight whose departureTime is in the past even when status is ON_TIME', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        id: 24,
        departureTime: new Date('2026-12-25T01:00:00.000Z'),
        arrivalTime: new Date('2026-12-25T03:00:00.000Z'),
        status: FlightStatus.ON_TIME,
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'vi')
      .send({
        selectedSegments: [
          { flightId: 24, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: [
          {
            field: 'selectedSegments.0.flightId',
            reason: 'Chuyến bay 24 đã quá thời gian ngừng bán 3 giờ trước giờ khởi hành (BR-04).',
          },
        ],
      },
    });
  });

  it('serializes MySQL BIGINT string ids to numbers and matches fareClassId precisely', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        id: '10' as unknown as number,
        fareClasses: [makeFareClass({ id: '100' as unknown as number })],
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(200);

    expect(res.body.data.segments[0].flightId).toBe(10);
    expect(res.body.data.segments[0].fareClassId).toBe(100);
    expect(typeof res.body.data.segments[0].flightId).toBe('number');
    expect(typeof res.body.data.segments[0].fareClassId).toBe('number');
    const decoded = jwt.decode(res.body.data.repriceToken) as RepriceTokenPayload;
    expect(decoded.flightId).toBe(10);
    expect(decoded.fareClassId).toBe(100);
    expect(decoded.segments).toEqual([{ flightId: 10, fareClassId: 100 }]);
  });

  it('allows reprice for FlightStatus.DELAYED', async () => {
    const app = buildApp('0');
    mockFlights([makeFlight({ status: FlightStatus.DELAYED })]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.priceChanged).toBe(false);
  });

  it('rejects an inactive airline with 400 VALIDATION_FAILED', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({
        airline: {
          id: 1,
          codeIata: 'VN',
          name: 'Vietnam Airlines',
          logoUrl: null,
          isActive: false,
        } as unknown as Flight['airline'],
      }),
    ]);

    const res = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'en')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: [
          {
            field: 'selectedSegments.0.flightId',
            reason: 'Flight 10 is not available for repricing.',
          },
        ],
      },
    });
  });

  it('returns 400 VALIDATION_FAILED when flight/fare class is missing, mismatched, or not sellable', async () => {
    const app = buildApp('0');
    mockFlights([
      makeFlight({}),
      makeFlight({ id: 12, status: FlightStatus.CANCELLED }),
    ]);

    const missingFlight = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'vi')
      .send({
        selectedSegments: [
          { flightId: 999, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(missingFlight.body).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        details: [{ field: 'selectedSegments.0.flightId' }],
      },
    });
    expect(missingFlight.body.error.details[0].reason).toBe('Không tìm thấy chuyến bay: 999');

    const wrongFareClass = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [
          { flightId: 10, fareClassId: 999, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(wrongFareClass.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'selectedSegments.0.fareClassId' }],
    });
    expect(wrongFareClass.body.error.details[0].reason).toBe(
      'Hạng vé 999 không thuộc chuyến bay đã chọn.',
    );

    const cancelledFlight = await request(app)
      .post('/api/v1/public/flights/reprice')
      .set('Accept-Language', 'en')
      .send({
        selectedSegments: [
          { flightId: 12, fareClassId: 100, quotedTotalAmount: 2030000 },
        ],
        passengers: { adult: 1 },
      })
      .expect(400);
    expect(cancelledFlight.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'selectedSegments.0.flightId' }],
    });
    expect(cancelledFlight.body.error.details[0].reason).toBe(
      'Flight 12 is not available for repricing.',
    );
  });
});
