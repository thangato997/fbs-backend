import { afterEach, describe, expect, it, vi } from 'vitest';
import { CabinClass, type FlightFareClass } from '../../src/database/models/FlightFareClass.model.js';
import { flightFareClassRepository } from '../../src/database/repositories/flight.repositories.js';
import { getFlightFareRules } from '../../src/modules/flight/flight-fare-rules.service.js';

const fare = {
  id: 20,
  flightId: 10,
  classCode: 'ECO',
  fareFamilyName: 'Eco Standard',
  cabinClass: CabinClass.ECONOMY,
  carryOnKg: 7,
  checkedBaggageKg: 0,
  refundable: true,
  refundFee: '300000.00',
  exchangeable: true,
  exchangeFee: '150000.00',
} as FlightFareClass;

describe('getFlightFareRules', () => {
  afterEach(() => vi.restoreAllMocks());

  it('queries the pair and applies the approved MVP policy', async () => {
    const find = vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue(fare);
    const data = await getFlightFareRules(10, 20, 'en');

    expect(find).toHaveBeenCalledExactlyOnceWith({ id: 20, flightId: 10 });
    expect(data).toMatchObject({
      flightId: 10,
      fareClassId: 20,
      classCode: 'ECO',
      fareFamilyName: 'Eco Standard',
      cabinClass: CabinClass.ECONOMY,
      baggage: { carryOnKg: 7, checkedBaggageKg: 0, checkedBaggageNote: 'No checked baggage included.' },
      refundPolicy: {
        allowed: true, feeBefore24h: 300000, feeWithin24h: 300000, serviceFeeNonRefundable: true,
      },
      exchangePolicy: { allowed: true, feeBeforeFlight: 150000, minimumHoursBeforeDeparture: 3 },
    });
    expect(data.refundPolicy.summaryText).toContain('IROPS');
    expect(data.exchangePolicy.fareDifferenceRule)
      .toBe('You pay the difference if the new fare is higher. There is no refund if the new fare is lower.');
  });

  it('retains numeric zero fees and describes zero baggage', async () => {
    vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue({
      ...fare, carryOnKg: 0, refundFee: '0.00', exchangeFee: '0.00',
    } as FlightFareClass);
    const data = await getFlightFareRules(10, 20, 'en');

    expect(data.baggage.carryOnNote).toBe('No carry-on baggage included.');
    expect(data.refundPolicy).toMatchObject({ allowed: true, feeBefore24h: 0, feeWithin24h: 0 });
    expect(data.refundPolicy.summaryText).toContain('No airline refund fee');
    expect(data.exchangePolicy).toMatchObject({ allowed: true, feeBeforeFlight: 0 });
    expect(data.exchangePolicy.summaryText).toContain('No exchange fee');
  });

  it('omits inapplicable terms for disabled policies', async () => {
    vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue({
      ...fare, refundable: false, exchangeable: false,
    } as FlightFareClass);
    const data = await getFlightFareRules(10, 20, 'en');

    expect(data.refundPolicy).toEqual({
      allowed: false, serviceFeeNonRefundable: true, summaryText: expect.stringContaining('unavailable'),
    });
    expect(data.exchangePolicy).toEqual({
      allowed: false, summaryText: 'Voluntary exchanges are unavailable for this fare.',
    });
  });
});
