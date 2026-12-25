import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  calculateAllInFare,
  type FarePricingPolicy,
} from '../../src/modules/flight/flight-pricing.helper.js';

const SYNTHETIC_POLICY: FarePricingPolicy = {
  childBaseFareRatio: '0.75',
  infantBaseFareRatio: '0.10',
  childFeeApplicability: {
    tax: true,
    surcharge: true,
    serviceFee: true,
  },
  infantFeeApplicability: {
    tax: false,
    surcharge: false,
    serviceFee: false,
  },
};

describe('flight-pricing.helper', () => {
  it('computes per-type and total all-in VND for 2 ADT + 1 CHD + 1 INF using DECIMAL strings', () => {
    const result = calculateAllInFare({
      passengers: { adult: 2, child: 1, infant: 1 },
      fareComponents: {
        baseFare: '1450000.00',
        taxAmount: '440000.00',
        surcharge: '140000.00',
        serviceFee: '60000.00',
      },
      policy: SYNTHETIC_POLICY,
    });

    // Adult: 1,450,000 + 440,000 + 140,000 + 60,000 = 2,090,000
    // Child: 1,450,000 * 0.75 (1,087,500) + 440,000 + 140,000 + 60,000 = 1,727,500
    // Infant: 1,450,000 * 0.10 = 145,000
    // Total: 2 * 2,090,000 + 1 * 1,727,500 + 1 * 145,000 = 6,052,500
    expect(result).toEqual({
      baseFare: 1450000,
      taxAmount: 440000,
      surcharge: 140000,
      serviceFee: 60000,
      totalAllInPerAdult: 2090000,
      totalAllInPerChild: 1727500,
      totalAllInPerInfant: 145000,
      totalAllInAllPassengers: 6052500,
      currency: 'VND',
    });
  });

  it('returns null for totalAllInPerChild and totalAllInPerInfant when child and infant counts are zero', () => {
    const result = calculateAllInFare({
      passengers: { adult: 1, child: 0, infant: 0 },
      fareComponents: {
        baseFare: '1000000.00',
        taxAmount: '150000.00',
        surcharge: '200000.00',
        serviceFee: '50000.00',
      },
      policy: SYNTHETIC_POLICY,
    });

    expect(result.totalAllInPerAdult).toBe(1400000);
    expect(result.totalAllInPerChild).toBeNull();
    expect(result.totalAllInPerInfant).toBeNull();
    expect(result.totalAllInAllPassengers).toBe(1400000);
  });

  it('applies per-type fee applicability flags independently', () => {
    const infantPaysTaxPolicy: FarePricingPolicy = {
      childBaseFareRatio: '0.80',
      infantBaseFareRatio: '0.10',
      childFeeApplicability: { tax: true, surcharge: false, serviceFee: false },
      infantFeeApplicability: { tax: true, surcharge: false, serviceFee: true },
    };

    const result = calculateAllInFare({
      passengers: { adult: 1, child: 1, infant: 1 },
      fareComponents: {
        baseFare: 1000000,
        taxAmount: 100000,
        surcharge: 200000,
        serviceFee: 50000,
      },
      policy: infantPaysTaxPolicy,
    });

    expect(result.totalAllInPerAdult).toBe(1350000);
    expect(result.totalAllInPerChild).toBe(900000); // 800k + 100k tax
    expect(result.totalAllInPerInfant).toBe(250000); // 100k + 100k tax + 50k serviceFee
    expect(result.totalAllInAllPassengers).toBe(2500000);
  });

  it('rounds VND amounts using ROUND_HALF_UP by default and supports custom roundingMode', () => {
    // 1000002 * 0.75 = 750001.5 -> ROUND_HALF_UP = 750002
    const halfUp = calculateAllInFare({
      passengers: { adult: 1, child: 1, infant: 1 },
      fareComponents: {
        baseFare: '1000002.00',
        taxAmount: '0.00',
        surcharge: '0.00',
        serviceFee: '0.00',
      },
      policy: SYNTHETIC_POLICY,
    });
    expect(halfUp.totalAllInPerChild).toBe(750002);
    // 1000002 * 0.10 = 100000.2 -> 100000
    expect(halfUp.totalAllInPerInfant).toBe(100000);

    const halfDown = calculateAllInFare({
      passengers: { adult: 1, child: 1, infant: 0 },
      fareComponents: {
        baseFare: '1000002.00',
        taxAmount: '0.00',
        surcharge: '0.00',
        serviceFee: '0.00',
      },
      policy: {
        ...SYNTHETIC_POLICY,
        roundingMode: Decimal.ROUND_HALF_DOWN,
      },
    });
    expect(halfDown.totalAllInPerChild).toBe(750001);
  });

  it('rejects negative, NaN, Infinity, empty amounts, invalid ratios, and invalid passenger counts', () => {
    const validBase = {
      passengers: { adult: 1, child: 0, infant: 0 },
      fareComponents: {
        baseFare: '1000000.00',
        taxAmount: '100000.00',
        surcharge: '0.00',
        serviceFee: '0.00',
      },
      policy: SYNTHETIC_POLICY,
    };

    expect(() =>
      calculateAllInFare({
        ...validBase,
        fareComponents: { ...validBase.fareComponents, baseFare: '-1.00' },
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateAllInFare({
        ...validBase,
        fareComponents: { ...validBase.fareComponents, serviceFee: Number.NaN },
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateAllInFare({
        ...validBase,
        fareComponents: { ...validBase.fareComponents, taxAmount: Number.POSITIVE_INFINITY },
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateAllInFare({
        ...validBase,
        fareComponents: { ...validBase.fareComponents, surcharge: '   ' },
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateAllInFare({
        ...validBase,
        policy: { ...SYNTHETIC_POLICY, childBaseFareRatio: '1.25' },
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateAllInFare({
        ...validBase,
        passengers: { adult: 0, child: 1, infant: 0 },
      }),
    ).toThrow(RangeError);
  });
});
