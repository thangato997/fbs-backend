import { describe, expect, it } from 'vitest';
import {
  flightRepriceSchema,
  repricePassengerCountsSchema,
} from '../../src/modules/flight/flight-reprice.schema.js';

const validPayload = {
  selectedSegments: [{ flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 }],
  passengers: { adult: 1, child: 0, infant: 0 },
};

describe('flightRepriceSchema', () => {
  it('parses a valid reprice payload', () => {
    const parsed = flightRepriceSchema.parse(validPayload);
    expect(parsed).toEqual(validPayload);
  });

  it('defaults child and infant counts to 0 when omitted', () => {
    const parsed = flightRepriceSchema.parse({
      ...validPayload,
      passengers: { adult: 2 },
    });
    expect(parsed.passengers).toEqual({ adult: 2, child: 0, infant: 0 });
  });

  it('allows up to 5 selected segments', () => {
    const segments = Array.from({ length: 5 }, (_, index) => ({
      flightId: index + 1,
      fareClassId: index + 100,
      quotedTotalAmount: 1000000,
    }));
    expect(flightRepriceSchema.parse({ ...validPayload, selectedSegments: segments }).selectedSegments).toHaveLength(5);

    const sixSegments = [...segments, { flightId: 6, fareClassId: 106, quotedTotalAmount: 1000000 }];
    expect(() => flightRepriceSchema.parse({ ...validPayload, selectedSegments: sixSegments })).toThrow();
  });

  it('rejects missing or empty selectedSegments', () => {
    expect(() => flightRepriceSchema.parse({ passengers: { adult: 1 } })).toThrow();
    expect(() =>
      flightRepriceSchema.parse({ ...validPayload, selectedSegments: [] }),
    ).toThrow();
  });

  it('rejects invalid segment fields', () => {
    const invalidSegments = [
      { flightId: 0, fareClassId: 100, quotedTotalAmount: 100 },
      { flightId: 1.5, fareClassId: 100, quotedTotalAmount: 100 },
      { flightId: 10, fareClassId: -1, quotedTotalAmount: 100 },
      { flightId: 10, fareClassId: 100, quotedTotalAmount: -1 },
      { flightId: 10, fareClassId: 100, quotedTotalAmount: Number.POSITIVE_INFINITY },
      { flightId: 10, fareClassId: 100 },
    ];
    for (const segment of invalidSegments) {
      expect(() =>
        flightRepriceSchema.parse({ ...validPayload, selectedSegments: [segment] }),
      ).toThrow();
    }
  });

  it('rejects invalid passenger counts (BR-02, BR-03)', () => {
    expect(() => repricePassengerCountsSchema.parse({ adult: 0 })).toThrow();
    expect(() => repricePassengerCountsSchema.parse({ adult: 1.5 })).toThrow();
    expect(() => repricePassengerCountsSchema.parse({ adult: 1, child: -1 })).toThrow();
    expect(() => repricePassengerCountsSchema.parse({ adult: 1, infant: 2 })).toThrow();
    expect(() => repricePassengerCountsSchema.parse({ adult: 6, child: 4 })).toThrow();
    expect(() => repricePassengerCountsSchema.parse({ adult: 9, child: 0 })).not.toThrow();
    expect(() => repricePassengerCountsSchema.parse({ adult: 2, child: 1, infant: 2 })).not.toThrow();
  });

  it('requires passengers object', () => {
    expect(() =>
      flightRepriceSchema.parse({ selectedSegments: validPayload.selectedSegments }),
    ).toThrow();
  });
});
