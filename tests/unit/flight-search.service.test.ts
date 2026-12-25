import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Airport,
  airportRepository,
  CabinClass,
  type Flight,
  type FlightFareClass,
  flightRepository,
  FlightStatus,
} from '../../src/database/index.js';
import type { AppError } from '../../src/modules/common/apiResponse.js';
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
    baseFare: '1450000.00',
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
    departureTime: new Date('2026-12-25T05:00:00.000Z'),
    arrivalTime: new Date('2026-12-25T07:10:00.000Z'),
    status: FlightStatus.ON_TIME,
    delayMinutes: 0,
    airline: { id: 1, codeIata: 'VN', name: 'Vietnam Airlines', logoUrl: null, isActive: true },
    aircraft: { id: 1, modelName: 'Airbus A321' },
    fareClasses: [makeFareClass({})],
    ...overrides,
  } as unknown as Flight;
}

describe('FlightSearchService (Phase 1)', () => {
  const sgn = makeAirport({ id: 1, codeIata: 'SGN', countryCode: 'VN', timezone: 'Asia/Ho_Chi_Minh' });
  const han = makeAirport({ id: 2, codeIata: 'HAN', cityName: 'Hà Nội', airportName: 'Nội Bài', countryCode: 'VN', timezone: 'Asia/Ho_Chi_Minh' });
  const sin = makeAirport({ id: 3, codeIata: 'SIN', cityName: 'Singapore', airportName: 'Changi', countryCode: 'SG', timezone: 'Asia/Singapore' });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces 3h domestic cutoff using injected fixed clock', async () => {
    const fixedNow = new Date('2026-12-25T02:00:00.000Z'); // 09:00 +07
    const service = new FlightSearchService(() => fixedNow);

    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([
      // 2h59m59s away -> excluded
      makeFlight({
        id: 11,
        flightNumber: 'VN101',
        departureTime: new Date('2026-12-25T04:59:59.000Z'),
        arrivalTime: new Date('2026-12-25T07:09:59.000Z'),
      }),
      // Exactly 3h00m00s away -> eligible
      makeFlight({
        id: 12,
        flightNumber: 'VN102',
        departureTime: new Date('2026-12-25T05:00:00.000Z'),
        arrivalTime: new Date('2026-12-25T07:10:00.000Z'),
      }),
    ]);

    const input = flightSearchSchema.parse({
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
      passengers: { adult: 1, child: 0, infant: 0 },
      cabinClass: CabinClass.ECONOMY,
    });

    const results = await service.findEligibleSegmentCandidates(input);
    expect(results).toHaveLength(1);
    expect(results[0]?.isInternational).toBe(false);
    expect(results[0]?.cutoffHours).toBe(3);
    expect(results[0]?.candidates.map((c) => c.flightId)).toEqual([12]);
  });

  it('enforces 6h international cutoff using injected fixed clock', async () => {
    const fixedNow = new Date('2026-12-25T02:00:00.000Z');
    const service = new FlightSearchService(() => fixedNow);

    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, sin]);
    vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([
      // 5h59m59s away -> excluded
      makeFlight({
        id: 21,
        flightNumber: 'VN651',
        arrivalAirportId: 3,
        departureTime: new Date('2026-12-25T07:59:59.000Z'),
        arrivalTime: new Date('2026-12-25T10:00:00.000Z'),
      }),
      // Exactly 6h00m00s away -> eligible
      makeFlight({
        id: 22,
        flightNumber: 'VN653',
        arrivalAirportId: 3,
        departureTime: new Date('2026-12-25T08:00:00.000Z'),
        arrivalTime: new Date('2026-12-25T10:00:00.000Z'),
      }),
    ]);

    const input = flightSearchSchema.parse({
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'SIN', departDate: '2026-12-25' }],
      passengers: { adult: 1, child: 0, infant: 0 },
      cabinClass: CabinClass.ECONOMY,
    });

    const results = await service.findEligibleSegmentCandidates(input);
    expect(results[0]?.isInternational).toBe(true);
    expect(results[0]?.cutoffHours).toBe(6);
    expect(results[0]?.candidates.map((c) => c.flightId)).toEqual([22]);
  });

  it('filters out CANCELLED/DEPARTED flights and counts ADT+CHD (not INF) for seat availability', async () => {
    const fixedNow = new Date('2026-12-24T00:00:00.000Z');
    const service = new FlightSearchService(() => fixedNow);

    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    const searchSpy = vi.spyOn(flightRepository, 'searchDirectFlights').mockResolvedValue([
      makeFlight({ id: 31, status: FlightStatus.CANCELLED }),
      makeFlight({ id: 32, status: FlightStatus.DEPARTED }),
      makeFlight({
        id: 33,
        status: FlightStatus.DELAYED,
        delayMinutes: 15,
        fareClasses: [makeFareClass({ seatsAvailable: 2 })], // needs 3 (2 ADT + 1 CHD)
      }),
      makeFlight({
        id: 34,
        status: FlightStatus.ON_TIME,
        fareClasses: [makeFareClass({ seatsAvailable: 3 })], // exactly 3 seats, 1 INF doesn't need seat
      }),
    ]);

    const input = flightSearchSchema.parse({
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
      passengers: { adult: 2, child: 1, infant: 1 },
      cabinClass: CabinClass.ECONOMY,
    });

    const results = await service.findEligibleSegmentCandidates(input);
    expect(searchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        minSeatsAvailable: 3,
        cabinClass: CabinClass.ECONOMY,
      }),
    );
    expect(results[0]?.candidates.map((c) => c.flightId)).toEqual([34]);
  });

  it('rejects unknown airport codes and past/cutoff departure dates with 400 VALIDATION_FAILED', async () => {
    const fixedNow = new Date('2026-12-25T15:00:00.000Z'); // 22:00 +07; 2026-12-25 ends at 17:00Z (2h away < 3h)
    const service = new FlightSearchService(() => fixedNow);

    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn]); // HAN missing

    const unknownInput = flightSearchSchema.parse({
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-26' }],
      passengers: { adult: 1, child: 0, infant: 0 },
      cabinClass: CabinClass.ECONOMY,
    });

    await expect(service.findEligibleSegmentCandidates(unknownInput)).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
    } satisfies Partial<AppError>);

    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    const cutoffDateInput = flightSearchSchema.parse({
      tripType: 'ONE_WAY',
      segments: [{ origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' }],
      passengers: { adult: 1, child: 0, infant: 0 },
      cabinClass: CabinClass.ECONOMY,
    });

    await expect(service.findEligibleSegmentCandidates(cutoffDateInput)).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
    } satisfies Partial<AppError>);
  });

  it('queries both outbound and return segments for ROUND_TRIP', async () => {
    const fixedNow = new Date('2026-12-24T00:00:00.000Z');
    const service = new FlightSearchService(() => fixedNow);

    vi.spyOn(airportRepository, 'findByCodesIata').mockResolvedValue([sgn, han]);
    const searchSpy = vi
      .spyOn(flightRepository, 'searchDirectFlights')
      .mockResolvedValueOnce([makeFlight({ id: 41, departureAirportId: 1, arrivalAirportId: 2 })])
      .mockResolvedValueOnce([
        makeFlight({
          id: 42,
          flightNumber: 'VN202',
          departureAirportId: 2,
          arrivalAirportId: 1,
          departureTime: new Date('2026-12-28T05:00:00.000Z'),
          arrivalTime: new Date('2026-12-28T07:10:00.000Z'),
        }),
      ]);

    const input = flightSearchSchema.parse({
      tripType: 'ROUND_TRIP',
      segments: [
        { origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' },
        { origin: 'HAN', destination: 'SGN', departDate: '2026-12-28' },
      ],
      passengers: { adult: 1, child: 0, infant: 0 },
      cabinClass: CabinClass.ECONOMY,
    });

    const results = await service.findEligibleSegmentCandidates(input);
    expect(searchSpy).toHaveBeenCalledTimes(2);
    expect(results).toHaveLength(2);
    expect(results[0]?.segmentIndex).toBe(0);
    expect(results[0]?.candidates[0]?.flightId).toBe(41);
    expect(results[1]?.segmentIndex).toBe(1);
    expect(results[1]?.candidates[0]?.flightId).toBe(42);
  });
});
