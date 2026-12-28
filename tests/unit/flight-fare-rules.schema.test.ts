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
    undefined, '', '0', '010', '-1', '1.5', '1e2', '+1', ' 1', '0x1', 'x',
    '9007199254740992', ['1', '2'], { id: '1' },
  ].map((value) => ({ value })))('rejects $value for either ID', ({ value }) => {
    const paramsResult = fareRulesParamsSchema.safeParse({ flightId: value });
    const queryResult = fareRulesQuerySchema.safeParse({ fareClassId: value });
    expect(paramsResult.success).toBe(false);
    expect(queryResult.success).toBe(false);
  });

  it('returns descriptive field-specific error messages', () => {
    const paramsResult = fareRulesParamsSchema.safeParse({ flightId: '010' });
    const queryResult = fareRulesQuerySchema.safeParse({});
    expect(paramsResult.success).toBe(false);
    expect(queryResult.success).toBe(false);
    if (!paramsResult.success) {
      expect(paramsResult.error.issues[0]?.message).toContain('flightId');
    }
    if (!queryResult.success) {
      expect(queryResult.error.issues[0]?.message).toContain('fareClassId');
    }
  });
});
