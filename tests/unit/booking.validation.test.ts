import { describe, expect, it } from 'vitest';
import { PassengerType } from '../../src/database/models/BookingPassenger.model.js';
import {
  type BookingPassengerInput,
  createBookingSchema,
} from '../../src/modules/booking/booking.schema.js';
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
  it('rejects whitespace-only documentNumber on international flights (BR-07)', () => {
    const parsed = createBookingSchema.parse({
      repriceToken: 'token',
      contact: { fullName: 'Nguyen Van An', email: 'an.nguyen@email.com', phone: '0909888684' },
      segments: [{ flightId: 10, fareClassId: 100 }],
      passengers: [
        {
          tempId: 'pax_1',
          type: 'ADT',
          title: 'MR',
          lastName: 'NGUYEN',
          firstName: 'VAN AN',
          dob: '1995-08-15',
          nationality: 'VN',
          documentNumber: '   ',
          passportExpiry: '2028-09-01',
        },
      ],
    });
    expect(parsed.passengers[0]?.documentNumber).toBeNull();

    const error = captureError(() =>
      validateBookingPassengers({
        passengers: parsed.passengers,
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
});

describe('createBookingSchema (BR-03, BR-06, BR-07, sanitization)', () => {
  function rawPassenger(overrides: Record<string, unknown> = {}) {
    return {
      tempId: 'pax_1',
      type: 'ADT',
      title: 'MR',
      lastName: 'NGUYEN',
      firstName: 'VAN AN',
      dob: '1995-08-15',
      nationality: 'VN',
      ...overrides,
    };
  }

  function rawBooking(overrides: Record<string, unknown> = {}) {
    return {
      repriceToken: 'token',
      contact: { fullName: '  Nguyen Van An  ', email: '  an.nguyen@email.com  ', phone: '+84909888684' },
      segments: [{ flightId: 10, fareClassId: 100 }],
      passengers: [rawPassenger()],
      ...overrides,
    };
  }

  it('allows 9 ADT + 9 INF (BR-03 excludes infants from the 9-passenger limit)', () => {
    const adults = Array.from({ length: 9 }, (_, i) =>
      rawPassenger({ tempId: `adt_${i + 1}`, type: 'ADT' }),
    );
    const infants = Array.from({ length: 9 }, (_, i) =>
      rawPassenger({
        tempId: `inf_${i + 1}`,
        type: 'INF',
        title: 'MSTR',
        dob: '2026-12-01',
        accompanyingAdtTempId: `adt_${i + 1}`,
      }),
    );

    const parsed = createBookingSchema.safeParse(rawBooking({ passengers: [...adults, ...infants] }));
    expect(parsed.success).toBe(true);
  });

  it('rejects more than 9 seated passengers (9 ADT + 1 CHD) under BR-03', () => {
    const adults = Array.from({ length: 9 }, (_, i) =>
      rawPassenger({ tempId: `adt_${i + 1}`, type: 'ADT' }),
    );
    const child = rawPassenger({
      tempId: 'chd_1',
      type: 'CHD',
      title: 'MSTR',
      dob: '2020-05-01',
    });

    const parsed = createBookingSchema.safeParse(rawBooking({ passengers: [...adults, child] }));
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(['passengers']);
    }
  });

  it('trims and collapses spaces in names, rejects whitespace-only names (BR-06)', () => {
    const valid = createBookingSchema.parse(
      rawBooking({
        passengers: [rawPassenger({ lastName: '  NGUYEN  ', firstName: '  VAN   AN ' })],
      }),
    );
    expect(valid.passengers[0]?.lastName).toBe('NGUYEN');
    expect(valid.passengers[0]?.firstName).toBe('VAN AN');

    const blank = createBookingSchema.safeParse(
      rawBooking({ passengers: [rawPassenger({ lastName: '   ' })] }),
    );
    expect(blank.success).toBe(false);
  });

  it('normalizes phone, nationality, seatNumber, and trims contact/sessionId', () => {
    const parsed = createBookingSchema.parse(
      rawBooking({
        passengers: [rawPassenger({ nationality: ' vn ' })],
        seatSelections: [{ flightId: 10, passengerTempId: 'pax_1', seatNumber: ' 12b ' }],
        sessionId: '  sess_123  ',
      }),
    );
    expect(parsed.contact).toEqual({
      fullName: 'Nguyen Van An',
      email: 'an.nguyen@email.com',
      phone: '0909888684',
    });
    expect(parsed.passengers[0]?.nationality).toBe('VN');
    expect(parsed.seatSelections[0]?.seatNumber).toBe('12B');
    expect(parsed.sessionId).toBe('sess_123');
  });

  it('rejects invalid contact phone numbers and oversized multibyte documentNumber', () => {
    expect(
      createBookingSchema.safeParse(
        rawBooking({ contact: { fullName: 'An', email: 'an@email.com', phone: 'abc-not-a-phone' } }),
      ).success,
    ).toBe(false);

    expect(
      createBookingSchema.safeParse(
        rawBooking({ contact: { fullName: 'An', email: 'an@email.com', phone: '+6591234567' } }),
      ).success,
    ).toBe(true);

    // 30 4-byte emoji chars = 120 UTF-8 bytes (> 90 byte limit for AES-256-GCM inside VARCHAR(255))
    expect(
      createBookingSchema.safeParse(
        rawBooking({ passengers: [rawPassenger({ documentNumber: '😀'.repeat(30) })] }),
      ).success,
    ).toBe(false);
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
