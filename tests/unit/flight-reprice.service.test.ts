import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type Airport,
  CabinClass,
  type Flight,
  type FlightFareClass,
  flightRepository,
  FlightStatus,
} from '../../src/database/index.js';
import {
  PROVISIONAL_MVP_PRICING_POLICY,
  type MvpFlightPricingConfig,
} from '../../src/modules/flight/flight-pricing.config.js';
import { FlightRepriceService } from '../../src/modules/flight/flight-reprice.service.js';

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

function makeFlight(overrides: Partial<Flight> = {}): Flight {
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
    departureTime: new Date('2026-12-25T05:30:00.000Z'),
    arrivalTime: new Date('2026-12-25T07:40:00.000Z'),
    status: FlightStatus.ON_TIME,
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

describe('FlightRepriceService pricing breakdown', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rounds child/infant base fares with ROUND_HALF_UP and keeps breakdown totals consistent', async () => {
    const pricingConfig: MvpFlightPricingConfig = {
      provisionalPolicyApproved: false,
      serviceFeeVnd: '60000',
      policy: PROVISIONAL_MVP_PRICING_POLICY,
    };
    const fareClass = makeFareClass({
      baseFare: '1000002.00',
      taxAmount: '100000.00',
      surcharge: '0.00',
    });
    const flight = makeFlight({ fareClasses: [fareClass] });
    vi.spyOn(flightRepository, 'findForReprice').mockResolvedValue([flight]);

    // ADT: 1,000,002 + 100,000 + 60,000 = 1,160,002
    // CHD: 1,000,002 * 0.75 = 750,001.5 -> 750,002 + 100,000 + 60,000 = 910,002
    // INF: 1,000,002 * 0.10 = 100,000.2 -> 100,000
    const total = 1160002 + 910002 + 100000;
    const service = new FlightRepriceService(() => new Date('2026-12-25T02:00:00.000Z'));

    const result = await service.reprice(
      {
        selectedSegments: [
          { flightId: 10, fareClassId: 100, quotedTotalAmount: total },
        ],
        passengers: { adult: 1, child: 1, infant: 1 },
      },
      { pricingConfig, clock: () => new Date('2026-12-25T02:00:00.000Z') },
    );

    expect(result.priceBreakdown).toEqual({
      totalBaseFare: 1000002 + 750002 + 100000,
      totalTaxAndSurcharge: 100000 + 100000,
      totalServiceFee: 60000 + 60000,
      totalAllInAmount: total,
      currency: 'VND',
      passengerBreakdown: [
        {
          passengerType: 'ADT',
          count: 1,
          unitBaseFare: 1000002,
          unitTaxAndSurcharge: 160000,
          unitTotalAllIn: 1160002,
        },
        {
          passengerType: 'CHD',
          count: 1,
          unitBaseFare: 750002,
          unitTaxAndSurcharge: 160000,
          unitTotalAllIn: 910002,
        },
        {
          passengerType: 'INF',
          count: 1,
          unitBaseFare: 100000,
          unitTaxAndSurcharge: 0,
          unitTotalAllIn: 100000,
        },
      ],
    });
    for (const item of result.priceBreakdown.passengerBreakdown) {
      expect(item.unitBaseFare + item.unitTaxAndSurcharge).toBe(item.unitTotalAllIn);
    }
    expect(result.segments[0]?.seatsAvailable).toBe(10);
  });
});
