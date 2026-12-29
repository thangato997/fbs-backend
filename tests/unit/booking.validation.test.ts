import { describe, expect, it } from 'vitest';
import { PassengerType } from '../../src/database/models/BookingPassenger.model.js';
import type { BookingPassengerInput } from '../../src/modules/booking/booking.schema.js';
import {
  resolveExpectedPassengerType,
  validateBookingPassengers,
} from '../../src/modules/booking/booking.validation.js';
import { AppError } from '../../src/modules/common/apiResponse.js';

const domesticSegment = {
  departureTime: new Date('2027-03-01T02:00:00.000Z'), // 09:00 +07
  arrivalTime: new Date('2027-03-01T04:10:00.000Z'),
  departureTimeZone: 'Asia/Ho_Chi_Minh',
  arrivalTimeZone: 'Asia/Ho_Chi_Minh',
};

const internationalSegment = {
  departureTime: new Date('2027-03-01T02:00:00.000Z'),
  arrivalTime: new Date('2027-03-01T10:00:00.000Z'), // 18:00 +08 Singapore
  departureTimeZone: 'Asia/Ho_Chi_Minh',
  arrivalTimeZone: 'Asia/Singapore',
};

function adult(overrides: Partial<BookingPassengerInput> = {}): BookingPassengerInput {
  return {
    tempId: 'pax_1',
    type: PassengerType.ADT,
    title: 'MR',
    lastName: 'NGUYEN',
    firstName: 'VAN AN',
    dob: '1995-08-15',
    nationality: 'VN',
    documentNumber: null,
    passportExpiry: null,
    accompanyingAdtTempId: null,
    saveToProfile: false,
    ...overrides,
  };
}

function infant(overrides: Partial<BookingPassengerInput> = {}): BookingPassengerInput {
  return adult({
    tempId: 'pax_2',
    type: PassengerType.INF,
    title: 'MSTR',
    lastName: 'NGUYEN',
    firstName: 'BAO',
    dob: '2026-12-01',
    accompanyingAdtTempId: 'pax_1',
    ...overrides,
  });
}

describe('resolveExpectedPassengerType (BR-01)', () => {
  it('classifies by completed years on the travel date', () => {
    expect(resolveExpectedPassengerType('2015-03-01', '2027-03-01')).toBe(PassengerType.ADT);
    expect(resolveExpectedPassengerType('2015-03-02', '2027-03-01')).toBe(PassengerType.CHD);
    expect(resolveExpectedPassengerType('2016-03-01', '2027-03-01')).toBe(PassengerType.CHD);
    expect(resolveExpectedPassengerType('2025-03-02', '2027-03-01')).toBe(PassengerType.INF);
  });

  it('requires infants to be at least 14 days old and rejects future birth dates', () => {
    expect(resolveExpectedPassengerType('2027-02-15', '2027-03-01')).toBe(PassengerType.INF);
    expect(resolveExpectedPassengerType('2027-02-16', '2027-03-01')).toBeNull();
    expect(resolveExpectedPassengerType('2027-03-02', '2027-03-01')).toBeNull();
  });
});

describe('validateBookingPassengers', () => {
  it('accepts a valid ADT + INF domestic booking', () => {
    expect(() =>
      validateBookingPassengers({
        passengers: [adult(), infant()],
        segments: [domesticSegment],
        isInternational: false,
        locale: 'en',
      }),
    ).not.toThrow();
  });

  it('rejects a 2-year-old declared as INF with PASSENGER_AGE_MISMATCH on the dob field', () => {
    const error = captureError(() =>
      validateBookingPassengers({
        passengers: [adult(), infant({ dob: '2025-02-28' })],
        segments: [domesticSegment],
        isInternational: false,
        locale: 'en',
      }),
    );
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      statusCode: 400,
      code: 'PASSENGER_AGE_MISMATCH',
      details: [{ field: 'passengers[1].dob' }],
    });
  });

  it('requires each infant to reference an adult in the same booking (BR-02)', () => {
    const error = captureError(() =>
      validateBookingPassengers({
        passengers: [adult(), infant({ accompanyingAdtTempId: 'missing' })],
        segments: [domesticSegment],
        isInternational: false,
        locale: 'en',
      }),
    );
    expect(error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'passengers[1].accompanyingAdtTempId' }],
    });
  });

  it('rejects two infants sharing one adult (BR-02)', () => {
    const error = captureError(() =>
      validateBookingPassengers({
        passengers: [
          adult(),
          infant(),
          infant({ tempId: 'pax_3', firstName: 'MINH' }),
        ],
        segments: [domesticSegment],
        isInternational: false,
        locale: 'en',
      }),
    );
    expect(error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'passengers[2].accompanyingAdtTempId' }],
    });
  });

  it('requires passport data on international flights (BR-07)', () => {
    const error = captureError(() =>
      validateBookingPassengers({
        passengers: [adult()],
        segments: [internationalSegment],
        isInternational: true,
        locale: 'en',
      }),
    );
    expect(error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [{ field: 'passengers[0].documentNumber' }],
    });
  });

  it('rejects passports expiring before 6 months after the last arrival (BR-07)', () => {
    const error = captureError(() =>
      validateBookingPassengers({
        passengers: [
          adult({
            documentNumber: 'C1234567',
            passportExpiry: '2027-08-31',
          }),
        ],
        segments: [internationalSegment],
        isInternational: true,
        locale: 'en',
      }),
    );
    expect(error).toMatchObject({
      code: 'PASSPORT_EXPIRY_INVALID',
      details: [{ field: 'passengers[0].passportExpiry' }],
    });
  });

  it('accepts a passport valid for at least 6 months after the last arrival (BR-07)', () => {
    expect(() =>
      validateBookingPassengers({
        passengers: [
          adult({
            documentNumber: 'C1234567',
            passportExpiry: '2027-09-01',
          }),
        ],
        segments: [internationalSegment],
        isInternational: true,
        locale: 'en',
      }),
    ).not.toThrow();
  });
});

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected function to throw');
}
