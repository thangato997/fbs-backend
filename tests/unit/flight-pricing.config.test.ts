import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createValidatedMvpPricingConfig,
  getDefaultMvpPricingConfig,
  loadMvpPricingConfigFromEnv,
  PROVISIONAL_MVP_PRICING_POLICY,
} from '../../src/modules/flight/flight-pricing.config.js';

describe('flight-pricing.config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('accepts explicit "0" and valid non-negative VND values with trimmed whitespace', () => {
    const zeroConfig = loadMvpPricingConfigFromEnv({ FLIGHT_MVP_SERVICE_FEE_VND: '0' });
    expect(zeroConfig).toEqual({
      provisionalPolicyApproved: false,
      serviceFeeVnd: '0',
      policy: PROVISIONAL_MVP_PRICING_POLICY,
    });

    const trimmedConfig = loadMvpPricingConfigFromEnv({
      FLIGHT_MVP_SERVICE_FEE_VND: '  60000  ',
    });
    expect(trimmedConfig.serviceFeeVnd).toBe('60000');

    const decimalConfig = loadMvpPricingConfigFromEnv({
      FLIGHT_MVP_SERVICE_FEE_VND: '12500.50',
    });
    expect(decimalConfig.serviceFeeVnd).toBe('12500.50');

    const numericConfig = createValidatedMvpPricingConfig({
      provisionalPolicyApproved: false,
      serviceFeeVnd: 0,
      policy: PROVISIONAL_MVP_PRICING_POLICY,
    });
    expect(numericConfig.serviceFeeVnd).toBe(0);
  });

  it('rejects missing, empty, whitespace-only, negative, NaN, Infinity, and malformed values', () => {
    const invalidEnvValues: Array<string | undefined> = [
      undefined,
      '',
      '   ',
      '\t\n',
      '-1',
      '-0.01',
      'NaN',
      'Infinity',
      '-Infinity',
      '12abc',
      '1,000',
      '1_000',
      '1e5',
      '.5',
      '10.',
      '+100',
    ];

    for (const value of invalidEnvValues) {
      expect(() =>
        loadMvpPricingConfigFromEnv({ FLIGHT_MVP_SERVICE_FEE_VND: value }),
      ).toThrow();
    }

    for (const numericValue of [
      -1,
      -0.01,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(() =>
        createValidatedMvpPricingConfig({
          provisionalPolicyApproved: false,
          serviceFeeVnd: numericValue,
          policy: PROVISIONAL_MVP_PRICING_POLICY,
        }),
      ).toThrow();
    }
  });

  it('fails fast on loadMvpPricingConfigFromEnv when FLIGHT_MVP_SERVICE_FEE_VND is invalid and resolves getDefaultMvpPricingConfig()', () => {
    expect(() =>
      loadMvpPricingConfigFromEnv({ FLIGHT_MVP_SERVICE_FEE_VND: '' }),
    ).toThrow();

    const defaultConfig = getDefaultMvpPricingConfig();
    expect(defaultConfig.provisionalPolicyApproved).toBe(false);
    expect(defaultConfig.serviceFeeVnd).toBeDefined();
    expect(defaultConfig.policy).toEqual(PROVISIONAL_MVP_PRICING_POLICY);

    const customEnvConfig = loadMvpPricingConfigFromEnv({
      FLIGHT_MVP_SERVICE_FEE_VND: ' 45000 ',
    });
    expect(customEnvConfig.provisionalPolicyApproved).toBe(false);
    expect(customEnvConfig.serviceFeeVnd).toBe('45000');
  });
});
```[cite: 16]

---

### 2. `tests/unit/flight-search.phase2b.test.ts`

```typescript
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  createValidatedMvpPricingConfig,
  getDefaultMvpPricingConfig,
} from '../../src/modules/flight/flight-pricing.config.js';
import { flightSearchSchema } from '../../src/modules/flight/flight-search.schema.js';
import { FlightSearchService } from '../../src/modules/flight/flight-search.service.js';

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
    baseFare: '1000000.00',
    taxAmount: '150000.00',
    surcharge: '200000.00',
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
    flightNumber: 'VN101',
    airlineId: 1,
    aircraftId: 1,
    departureAirportId: 1,
    arrivalAirportId: 2,
    departureTerminal: 'T1',
    arrivalTerminal: 'T1',
    departureTime: new Date('2026-12-25T00:00:00.000Z'), // 07:00 +07 (MORNING)
    arrivalTime: new Date('2026-12-25T02:10:00.000Z'), // 130m
    status: FlightStatus.ON_TIME,
    delayMinutes: 0,
    airline: { id: 1, codeIata: 'VN', name: 'Vietnam Airlines', logoUrl: null, isActive: true },
    aircraft: { id: 1, modelName: 'Airbus A321' },
    fareClasses: [makeFareClass({})],
    ...overrides,
  } as unknown as Flight;
}

describe('FlightSearchService Phase 2B (pricing, filters, sorting, pagination)', () => {
  const sgn = makeAirport({ id: 1, codeIata: 'SGN', countryCode: 'VN', timezone: 'Asia/Ho_Chi_Minh' });
  const han = makeAirport({ id: 2, codeIata: 'HAN', cityName: 'Hà Nội', airportName: 'Nội Bài', countryCode: 'VN', timezone: 'Asia/Ho_Chi_Minh' });
  const fixedNow = new Date('2026-12-24T00:00:00.000Z');

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubEnv('FLIGHT_MVP_SERVICE_FEE_VND', '0');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('validates provisional MVP pricing config and rejects invalid values', () => {
    const defaultConfig = getDefaultMvpPricingConfig();
    expect(defaultConfig.provisionalPolicyApproved).toBe(false);
    expect(defaultConfig.serviceFeeVnd).toBe('0');
    expect(defaultConfig.policy.childBaseFareRatio).toBe('0.75');
    expect(defaultConfig.policy.infantBaseFareRatio).toBe('0.10');

    expect(() =>
      createValidatedMvpPricingConfig({
        ...defaultConfig,
        serviceFeeVnd: '-1000',
      }),
    ).toThrow();
  });

  it('computes fixture all-in totals (2 ADT + 1 CHD + 1 INF) with configurable serviceFee and VI/EN labels', async () => {
    const service = new FlightSearchService(() => fixedNow);
    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([
      makeFlight({
        id: 101,
        flightNumber: 'VN214',
        fareClasses: [
          makeFareClass({
            id: 3001,
            baseFare: '1450000.00',
            taxAmount: '440000.00',
            surcharge: '140000.00',
            checkedBaggageKg: 23,
            refundable: true,
            refundFee: '500000.00',
          }),
        ],
      }),
    ]);

    const input = flightSearchSchema.parse({
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
      passengers: { adult: 2, child: 1, infant: 1 },
      cabinClass: CabinClass.ECONOMY,
    });

    const customPricing = createValidatedMvpPricingConfig({
      ...getDefaultMvpPricingConfig(),
      serviceFeeVnd: '60000',
    });

    const viResult = await service.searchFlights(input, {
      locale: 'vi',
      pricingConfig: customPricing,
    });

    const card = viResult.segmentResults[0]?.flights[0];
    expect(card?.durationDisplay).toBe('2g 10p');
    expect(card?.stopSummaryText).toBe('Bay thẳng');
    expect(card?.lowestAllInPrice).toBe(2090000);
    expect(card?.fareFamilies[0]).toMatchObject({
      fareClassId: 3001,
      baseFare: 1450000,
      taxAmount: 440000,
      surcharge: 140000,
      serviceFee: 60000,
      totalAllInPerAdult: 2090000,
      totalAllInPerChild: 1727500,
      totalAllInPerInfant: 145000,
      totalAllInAllPassengers: 6052500,
      currency: 'VND',
      refundFee: 500000,
    });

    const enResult = await service.searchFlights(input, {
      locale: 'en',
      pricingConfig: getDefaultMvpPricingConfig(),
    });
    const enCard = enResult.segmentResults[0]?.flights[0];
    expect(enCard?.durationDisplay).toBe('2h 10m');
    expect(enCard?.stopSummaryText).toBe('Direct');
    expect(enCard?.fareFamilies[0]?.serviceFee).toBe(0);
    expect(enCard?.fareFamilies[0]?.totalAllInPerAdult).toBe(2030000);
  });

  it('computes filterAggregations before AND filters and applies price/airline/slot filters', async () => {
    const service = new FlightSearchService(() => fixedNow);
    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([
      makeFlight({
        id: 1,
        flightNumber: 'VN101',
        departureTime: new Date('2026-12-25T00:00:00.000Z'), // 07:00 +07 MORNING
        arrivalTime: new Date('2026-12-25T02:10:00.000Z'),
        airline: { id: 1, codeIata: 'VN', name: 'Vietnam Airlines', logoUrl: null, isActive: true } as Flight['airline'],
        fareClasses: [makeFareClass({ id: 1, baseFare: '1500000.00', taxAmount: '150000.00', surcharge: '200000.00' })], // 1,850,000
      }),
      makeFlight({
        id: 2,
        flightNumber: 'VJ102',
        departureTime: new Date('2026-12-25T06:00:00.000Z'), // 13:00 +07 AFTERNOON
        arrivalTime: new Date('2026-12-25T08:05:00.000Z'),
        airline: { id: 2, codeIata: 'VJ', name: 'Vietjet Air', logoUrl: null, isActive: true } as Flight['airline'],
        fareClasses: [makeFareClass({ id: 2, baseFare: '900000.00', taxAmount: '150000.00', surcharge: '200000.00' })], // 1,250,000
      }),
      makeFlight({
        id: 3,
        flightNumber: 'VJ103',
        departureTime: new Date('2026-12-25T01:00:00.000Z'), // 08:00 +07 MORNING
        arrivalTime: new Date('2026-12-25T03:00:00.000Z'),
        airline: { id: 2, codeIata: 'VJ', name: 'Vietjet Air', logoUrl: null, isActive: true } as Flight['airline'],
        fareClasses: [makeFareClass({ id: 3, baseFare: '1100000.00', taxAmount: '150000.00', surcharge: '200000.00' })], // 1,450,000
      }),
    ]);

    const input = flightSearchSchema.parse({
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
      passengers: { adult: 1, child: 0, infant: 0 },
      cabinClass: CabinClass.ECONOMY,
      filters: {
        airlineCodes: ['VJ'],
        departureTimeSlots: ['MORNING'],
        priceRange: { min: 1300000, max: 1600000 },
      },
    });

    const res = await service.searchFlights(input);

    // Aggregations reflect all 3 eligible pre-filter candidates
    expect(res.filterAggregations).toEqual({
      stops: {
        directMinPrice: 1250000,
        oneStopMinPrice: null,
        twoPlusStopsMinPrice: null,
      },
      airlines: [
        { airlineCode: 'VJ', airlineName: 'Vietjet Air', minPrice: 1250000, flightCount: 2 },
        { airlineCode: 'VN', airlineName: 'Vietnam Airlines', minPrice: 1850000, flightCount: 1 },
      ],
      priceRange: { min: 1250000, max: 1850000 },
    });

    // Only VJ103 matches VJ + MORNING + [1.3M..1.6M]
    expect(res.segmentResults[0]?.flights.map((f) => f.primaryFlightNumber)).toEqual(['VJ103']);
    expect(res.pagination).toEqual({
      page: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
    });
  });

  it('paginates unequal ROUND_TRIP segments independently with totalElements = max(segment totals)', async () => {
    const service = new FlightSearchService(() => fixedNow);
    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);

    const outboundFlights = [
      makeFlight({
        id: 11,
        flightNumber: 'VN101',
        fareClasses: [makeFareClass({ baseFare: '1400000.00' })], // 1,750,000
      }),
      makeFlight({
        id: 12,
        flightNumber: 'VJ102',
        fareClasses: [makeFareClass({ baseFare: '1000000.00' })], // 1,350,000
      }),
      makeFlight({
        id: 13,
        flightNumber: 'QH103',
        fareClasses: [makeFareClass({ baseFare: '1200000.00' })], // 1,550,000
      }),
    ];

    const returnFlights = [
      makeFlight({
        id: 21,
        flightNumber: 'VN201',
        departureAirportId: 2,
        arrivalAirportId: 1,
        departureTime: new Date('2026-12-28T05:00:00.000Z'),
        arrivalTime: new Date('2026-12-28T07:10:00.000Z'),
        fareClasses: [makeFareClass({ baseFare: '1100000.00' })], // 1,450,000
      }),
    ];

    vi.spyOn(flightRepository, 'searchDirectFlights')
      .mockResolvedValueOnce(outboundFlights)
      .mockResolvedValueOnce(returnFlights);

    const page0Input = flightSearchSchema.parse({
      tripType: 'ROUND_TRIP',
      segments: [
        { origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' },
        { origin: 'HAN', destination: 'SGN', departDate: '2026-12-28' },
      ],
      passengers: { adult: 1, child: 0, infant: 0 },
      cabinClass: CabinClass.ECONOMY,
      sortBy: 'PRICE_ASC',
      page: 0,
      size: 2,
    });

    const page0 = await service.searchFlights(page0Input);
    expect(page0.pagination).toEqual({
      page: 0,
      size: 2,
      totalElements: 3,
      totalPages: 2,
    });
    expect(page0.segmentResults[0]?.flights.map((f) => f.primaryFlightNumber)).toEqual([
      'VJ102',
      'QH103',
    ]);
    expect(page0.segmentResults[1]?.flights.map((f) => f.primaryFlightNumber)).toEqual(['VN201']);

    vi.spyOn(flightRepository, 'searchDirectFlights')
      .mockResolvedValueOnce(outboundFlights)
      .mockResolvedValueOnce(returnFlights);

    const page1 = await service.searchFlights({ ...page0Input, page: 1 });
    expect(page1.pagination).toEqual({
      page: 1,
      size: 2,
      totalElements: 3,
      totalPages: 2,
    });
    expect(page1.segmentResults[0]?.flights.map((f) => f.primaryFlightNumber)).toEqual(['VN101']);
    expect(page1.segmentResults[1]?.flights).toEqual([]);
  });
});
```[cite: 17]

---

Sau khi lưu 2 file, chạy lại kiểm tra:
```bash
npm run lint && npm run typecheck && npm test && npm run build
