import { describe, expect, it } from 'vitest';
import {
  fareRulesParamsSchema,
  fareRulesQuerySchema,
} from '../../src/modules/flight/flight-fare-rules.schema.js';

describe('fare rules ID schemas', () => {
  it('parses positive safe integer strings', () => {
    expect(fareRulesParamsSchema.parse({ flightId: '10' })).toEqual({ flightId: 10 });
    expect(fareRulesQuerySchema.parse({ fareClassId: String(Number.MAX_SAFE_INTEGER) }))
      .toEqual({ fareClassId: Number.MAX_SAFE_INTEGER });
  });

  it.each([
    undefined, '', '0', '-1', '1.5', '1e2', '+1', ' 1', '0x1', 'x',
    '9007199254740992', ['1', '2'], { id: '1' },
  ].map((value) => ({ value })))('rejects $value for either ID', ({ value }) => {
    expect(fareRulesParamsSchema.safeParse({ flightId: value }).success).toBe(false);
    expect(fareRulesQuerySchema.safeParse({ fareClassId: value }).success).toBe(false);
  });
});
