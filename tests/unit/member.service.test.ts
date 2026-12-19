import { describe, expect, it } from 'vitest';
import { PassengerType } from '../../src/database/index.js';
import {
  derivePassengerType,
  isPassportValidForSixMonths,
} from '../../src/modules/member/member.service.js';

describe('member passenger helpers (BE-19)', () => {
  it('derives passenger types on exact birthday boundaries', () => {
    expect(derivePassengerType('2024-12-17', new Date('2026-12-16T12:00:00.000Z'))).toBe(
      PassengerType.INF,
    );
    expect(derivePassengerType('2024-12-17', new Date('2026-12-17T12:00:00.000Z'))).toBe(
      PassengerType.CHD,
    );
    expect(derivePassengerType('2014-12-17', new Date('2026-12-16T12:00:00.000Z'))).toBe(
      PassengerType.CHD,
    );
    expect(derivePassengerType('2014-12-17', new Date('2026-12-17T12:00:00.000Z'))).toBe(
      PassengerType.ADT,
    );
  });

  it('requires a passport expiry at least six calendar months away and clamps month-end dates', () => {
    const reference = new Date('2026-08-31T12:00:00.000Z');
    expect(isPassportValidForSixMonths('2027-02-28', reference)).toBe(true);
    expect(isPassportValidForSixMonths('2027-02-27', reference)).toBe(false);
    expect(isPassportValidForSixMonths(null, reference)).toBeNull();
  });
});
