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

  it('rejects duplicate flightId across selectedSegments at the duplicate path', () => {
    const result = flightRepriceSchema.safeParse({
      selectedSegments: [
        { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000 },
        { flightId: 10, fareClassId: 101, quotedTotalAmount: 2500000 },
      ],
      passengers: { adult: 1 },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['selectedSegments', 1, 'flightId']);
    }
  });

  it('rejects fractional quotedTotalAmount and bounds it by MAX_SAFE_INTEGER and the safe sum across segments', () => {
    const decimalQuoted = flightRepriceSchema.safeParse({
      selectedSegments: [
        { flightId: 10, fareClassId: 100, quotedTotalAmount: 2030000.4 },
      ],
      passengers: { adult: 1 },
    });
    expect(decimalQuoted.success).toBe(false);
    if (!decimalQuoted.success) {
      expect(decimalQuoted.error.issues[0]?.path).toEqual([
        'selectedSegments',
        0,
        'quotedTotalAmount',
      ]);
    }

    const maxQuoted = flightRepriceSchema.parse({
      selectedSegments: [
        { flightId: 10, fareClassId: 100, quotedTotalAmount: Number.MAX_SAFE_INTEGER },
      ],
      passengers: { adult: 1 },
    });
    expect(maxQuoted.selectedSegments[0]?.quotedTotalAmount).toBe(Number.MAX_SAFE_INTEGER);

    expect(() =>
      flightRepriceSchema.parse({
        selectedSegments: [
          {
            flightId: 10,
            fareClassId: 100,
            quotedTotalAmount: Number.MAX_SAFE_INTEGER + 1,
          },
        ],
        passengers: { adult: 1 },
      }),
    ).toThrow();

    const overflowSum = flightRepriceSchema.safeParse({
      selectedSegments: [
        { flightId: 10, fareClassId: 100, quotedTotalAmount: Number.MAX_SAFE_INTEGER },
        { flightId: 11, fareClassId: 200, quotedTotalAmount: 1 },
      ],
      passengers: { adult: 1 },
    });
    expect(overflowSum.success).toBe(false);
    if (!overflowSum.success) {
      expect(overflowSum.error.issues[0]?.path).toEqual(['selectedSegments']);
    }
  });

  it('requires passengers object', () => {
    expect(() =>
      flightRepriceSchema.parse({ selectedSegments: validPayload.selectedSegments }),
    ).toThrow();
  });
});
