import { i18next } from '../../config/i18n.js';
import { PassengerType } from '../../database/models/BookingPassenger.model.js';
import { AppError, type ErrorDetail } from '../common/apiResponse.js';
import { addMonthsClamped } from '../member/member.service.js';
import { getLocalDateTimeParts, type SupportedLocale } from '../flight/flight-search.timezone.js';
import type { BookingPassengerInput } from './booking.schema.js';

const INFANT_MIN_AGE_DAYS = 14;
const MS_PER_DAY = 86_400_000;

export interface PassengerValidationSegment {
  departureTime: Date;
  arrivalTime: Date;
  departureTimeZone: string;
  arrivalTimeZone: string;
}

export interface ValidateBookingPassengersParams {
  passengers: BookingPassengerInput[];
  segments: PassengerValidationSegment[];
  isInternational: boolean;
  locale: SupportedLocale;
}

function dayDiff(fromDateKey: string, toDateKey: string): number {
  const from = Date.parse(`${fromDateKey}T00:00:00Z`);
  const to = Date.parse(`${toDateKey}T00:00:00Z`);
  return Math.round((to - from) / MS_PER_DAY);
}

function completedYears(birthDateKey: string, onDateKey: string): number {
  const [birthYear = 0, birthMonth = 0, birthDay = 0] = birthDateKey.split('-').map(Number);
  const [onYear = 0, onMonth = 0, onDay = 0] = onDateKey.split('-').map(Number);
  let years = onYear - birthYear;
  if (onMonth < birthMonth || (onMonth === birthMonth && onDay < birthDay)) {
    years -= 1;
  }
  return years;
}

/**
 * BR-01: ADT >= 12, CHD 2-11, INF from 14 days old up to < 2 years, evaluated on the departure date.
 * Returns null when the date of birth matches no passenger category.
 */
export function resolveExpectedPassengerType(
  birthDateKey: string,
  travelDateKey: string,
): PassengerType | null {
  const days = dayDiff(birthDateKey, travelDateKey);
  if (days < 0) {
    return null;
  }
  const years = completedYears(birthDateKey, travelDateKey);
  if (years >= 12) {
    return PassengerType.ADT;
  }
  if (years >= 2) {
    return PassengerType.CHD;
  }
  if (days >= INFANT_MIN_AGE_DAYS) {
    return PassengerType.INF;
  }
  return null;
}

export function buildValidationError(field: string, reason: string): AppError {
  return new AppError({
    statusCode: 400,
    code: 'VALIDATION_FAILED',
    details: [{ field, reason }],
  });
}

function buildAgeMismatchError(detail: ErrorDetail): AppError {
  return new AppError({
    statusCode: 400,
    code: 'PASSENGER_AGE_MISMATCH',
    details: [detail],
  });
}

export function validateBookingPassengers(params: ValidateBookingPassengersParams): void {
  const { passengers, segments, isInternational, locale } = params;
  const t = (key: string, options?: Record<string, unknown>): string =>
    i18next.t(key, { lng: locale, ...options });

  const seenTempIds = new Set<string>();
  passengers.forEach((passenger, index) => {
    if (seenTempIds.has(passenger.tempId)) {
      throw buildValidationError(
        `passengers[${index}].tempId`,
        t('booking.errors.duplicateTempId', { tempId: passenger.tempId }),
      );
    }
    seenTempIds.add(passenger.tempId);
  });

  passengers.forEach((passenger, index) => {
    for (const segment of segments) {
      const departureDateKey = getLocalDateTimeParts(
        segment.departureTime,
        segment.departureTimeZone,
      ).dateKey;
      const expectedType = resolveExpectedPassengerType(passenger.dob, departureDateKey);
      if (expectedType !== passenger.type) {
        throw buildAgeMismatchError({
          field: `passengers[${index}].dob`,
          reason: t('booking.errors.passengerAgeMismatch', {
            type: passenger.type,
            date: departureDateKey,
          }),
        });
      }
    }
  });

  const adultTempIds = new Set(
    passengers.filter((passenger) => passenger.type === PassengerType.ADT).map((p) => p.tempId),
  );
  const claimedAdultTempIds = new Set<string>();
  passengers.forEach((passenger, index) => {
    if (passenger.type !== PassengerType.INF) {
      return;
    }
    const adultTempId = passenger.accompanyingAdtTempId;
    if (!adultTempId || !adultTempIds.has(adultTempId)) {
      throw buildValidationError(
        `passengers[${index}].accompanyingAdtTempId`,
        t('booking.errors.infantAccompanyingAdtInvalid'),
      );
    }
    if (claimedAdultTempIds.has(adultTempId)) {
      throw buildValidationError(
        `passengers[${index}].accompanyingAdtTempId`,
        t('booking.errors.infantAccompanyingAdtDuplicate', { tempId: adultTempId }),
      );
    }
    claimedAdultTempIds.add(adultTempId);
  });

  if (!isInternational) {
    return;
  }

  const lastSegment = segments.reduce<PassengerValidationSegment | undefined>(
    (latest, segment) =>
      !latest || segment.arrivalTime.getTime() > latest.arrivalTime.getTime() ? segment : latest,
    undefined,
  );
  if (!lastSegment) {
    return;
  }
  const lastArrivalDateKey = getLocalDateTimeParts(
    lastSegment.arrivalTime,
    lastSegment.arrivalTimeZone,
  ).dateKey;
  const minPassportExpiry = addMonthsClamped(lastArrivalDateKey, 6);

  passengers.forEach((passenger, index) => {
    if (!passenger.documentNumber) {
      throw buildValidationError(
        `passengers[${index}].documentNumber`,
        t('booking.errors.passportRequired'),
      );
    }
    if (!passenger.passportExpiry) {
      throw buildValidationError(
        `passengers[${index}].passportExpiry`,
        t('booking.errors.passportRequired'),
      );
    }
    if (passenger.passportExpiry < minPassportExpiry) {
      throw new AppError({
        statusCode: 400,
        code: 'PASSPORT_EXPIRY_INVALID',
        details: [
          {
            field: `passengers[${index}].passportExpiry`,
            reason: t('booking.errors.passportExpiryTooSoon', { date: minPassportExpiry }),
          },
        ],
      });
    }
  });
}
