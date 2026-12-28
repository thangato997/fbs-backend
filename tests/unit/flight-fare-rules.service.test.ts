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

  it('queries the pair, splits localized rules, and applies the approved MVP policy', async () => {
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
    expect(data.localizedSections).toHaveLength(3);
    expect(data.localizedSections[0]?.rules).toHaveLength(2);
    expect(data.localizedSections[1]?.rules).toHaveLength(2);
    expect(data.localizedSections[2]?.rules).toHaveLength(2);
  });

  it('retains numeric zero fees, clarifies 24h bands, and describes zero baggage', async () => {
    vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue({
      ...fare, carryOnKg: 0, checkedBaggageKg: 23, refundFee: '0.00', exchangeFee: '0.00',
    } as FlightFareClass);
    const data = await getFlightFareRules(10, 20, 'en');

    expect(data.baggage.carryOnNote).toBe('No carry-on baggage included.');
    expect(data.baggage.checkedBaggageNote).toBe('Checked baggage allowance: 23 kg.');
    expect(data.refundPolicy).toMatchObject({ allowed: true, feeBefore24h: 0, feeWithin24h: 0 });
    expect(data.refundPolicy.summaryText).toContain('No airline refund fee');
    expect(data.refundPolicy.summaryText).toContain('more than 24 hours before departure');
    expect(data.refundPolicy.summaryText).toContain('within 24 hours of departure');
    expect(data.exchangePolicy).toMatchObject({ allowed: true, feeBeforeFlight: 0 });
    expect(data.exchangePolicy.summaryText).toContain('No exchange fee');
  });

  it('omits inapplicable terms and contradictory service fee text for disabled policies (EN)', async () => {
    vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue({
      ...fare, refundable: false, exchangeable: false,
    } as FlightFareClass);
    const data = await getFlightFareRules(10, 20, 'en');

    expect(data.refundPolicy).toEqual({
      allowed: false,
      serviceFeeNonRefundable: true,
      summaryText: 'Voluntary refunds are unavailable for this fare (excluding qualifying flight disruptions / IROPS).',
    });
    expect(data.refundPolicy.summaryText).not.toContain('service fee');
    expect(data.exchangePolicy).toEqual({
      allowed: false,
      summaryText: 'Voluntary exchanges are unavailable for this fare.',
    });
    expect(data.localizedSections[1]?.rules).toHaveLength(1);
    expect(data.localizedSections[2]?.rules).toHaveLength(1);
  });

  it('defaults to Vietnamese and covers included baggage, zero refund fee, and paid exchange', async () => {
    vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue({
      ...fare, carryOnKg: 0, checkedBaggageKg: 23, refundFee: '0.00', exchangeFee: '150000.00',
    } as FlightFareClass);
    const data = await getFlightFareRules(10, 20);

    expect(data.baggage).toEqual({
      carryOnKg: 0,
      checkedBaggageKg: 23,
      carryOnNote: 'Không bao gồm hành lý xách tay.',
      checkedBaggageNote: 'Hành lý ký gửi tối đa 23 kg.',
    });
    expect(data.refundPolicy.summaryText).toContain('trên 24 giờ hoặc trong vòng 24 giờ');
    expect(data.exchangePolicy.summaryText).toContain('Phí đổi vé là');
    expect(data.exchangePolicy.summaryText).toContain('3 giờ');
    expect(data.localizedSections.map((section) => section.title)).toEqual(['Hành lý', 'Hoàn vé', 'Đổi vé']);
    expect(data.localizedSections[1]?.rules).toHaveLength(2);
    expect(data.localizedSections[2]?.rules).toHaveLength(2);
  });

  it('omits contradictory service fee text for disabled policies (VI)', async () => {
    vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue({
      ...fare, refundable: false, exchangeable: false,
    } as FlightFareClass);
    const data = await getFlightFareRules(10, 20, 'vi');

    expect(data.refundPolicy).toEqual({
      allowed: false,
      serviceFeeNonRefundable: true,
      summaryText: 'Hạng vé này không hỗ trợ hoàn vé tự nguyện (ngoại trừ trường hợp gián đoạn chuyến bay đủ điều kiện IROPS).',
    });
    expect(data.refundPolicy.summaryText).not.toContain('Phí dịch vụ hệ thống');
    expect(data.exchangePolicy).toEqual({
      allowed: false,
      summaryText: 'Hạng vé này không hỗ trợ đổi vé tự nguyện.',
    });
    expect(data.localizedSections[1]?.rules).toHaveLength(1);
    expect(data.localizedSections[2]?.rules).toHaveLength(1);
  });

  it('coerces mysql2 BIGINT string IDs and treats negative baggage defensively', async () => {
    vi.spyOn(flightFareClassRepository, 'findOne').mockResolvedValue({
      ...fare,
      id: '20' as unknown as number,
      flightId: '10' as unknown as number,
      carryOnKg: -1,
      checkedBaggageKg: -5,
    } as FlightFareClass);
    const data = await getFlightFareRules(10, 20, 'vi');

    expect(data.flightId).toBe(10);
    expect(data.fareClassId).toBe(20);
    expect(typeof data.flightId).toBe('number');
    expect(typeof data.fareClassId).toBe('number');
    expect(data.baggage.carryOnNote).toBe('Không bao gồm hành lý xách tay.');
    expect(data.baggage.checkedBaggageNote).toBe('Không bao gồm hành lý ký gửi.');
  });
});
