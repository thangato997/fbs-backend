import { describe, expect, it } from 'vitest';
import { DocumentType, PassengerGender } from '../../src/database/index.js';
import { savePassengerSchema } from '../../src/modules/member/member.schema.js';

const validPassenger = {
  title: 'MR',
  lastName: 'NGUYEN',
  firstName: 'VAN AN',
  gender: PassengerGender.MALE,
  dob: '0095-01-01',
  nationality: 'VN',
  documentType: DocumentType.PASSPORT,
};

describe('member schema calendar validation (BE-19)', () => {
  it('accepts 4-digit years below 100 instead of shifting them into the 1900s', () => {
    expect(savePassengerSchema.safeParse(validPassenger).success).toBe(true);
  });

  it('still rejects an impossible leap day for low and regular years', () => {
    expect(
      savePassengerSchema.safeParse({ ...validPassenger, dob: '0095-02-29' }).success,
    ).toBe(false);
    expect(
      savePassengerSchema.safeParse({ ...validPassenger, dob: '0096-02-29' }).success,
    ).toBe(true);
    expect(
      savePassengerSchema.safeParse({ ...validPassenger, dob: '2025-02-29' }).success,
    ).toBe(false);
  });
});
