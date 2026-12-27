import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { i18next } from '../../config/i18n.js';
import { AppError } from '../common/apiResponse.js';
import type { SupportedLocale } from './flight-search.timezone.js';

export const REPRICE_TOKEN_TTL_SECONDS = 15 * 60;
export const REPRICE_TOKEN_TYPE = 'reprice';
const MAX_REPRICE_SEGMENTS = 5;
const MAX_TOTAL_SEATED_PASSENGERS = 9;

export interface RepriceTokenPassengers {
  adult: number;
  child: number;
  infant: number;
}

export interface RepriceTokenSegment {
  flightId: number;
  fareClassId: number;
}

export interface RepriceTokenPayload extends jwt.JwtPayload {
  type: typeof REPRICE_TOKEN_TYPE;
  jti: string;
  flightId: number;
  fareClassId: number;
  segments: RepriceTokenSegment[];
  passengers: RepriceTokenPassengers;
  totalAmount: number;
  isInternational: boolean;
  iat: number;
  exp: number;
}

export interface SignRepriceTokenParams {
  segments: RepriceTokenSegment[];
  passengers: RepriceTokenPassengers;
  totalAmount: number;
  isInternational: boolean;
  now?: Date;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return isNonNegativeSafeInteger(value) && value > 0;
}

function isPassengerCounts(value: unknown): value is RepriceTokenPassengers {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (
    !isNonNegativeSafeInteger(candidate.adult) ||
    candidate.adult < 1 ||
    !isNonNegativeSafeInteger(candidate.child) ||
    !isNonNegativeSafeInteger(candidate.infant)
  ) {
    return false;
  }
  if (candidate.adult + candidate.child > MAX_TOTAL_SEATED_PASSENGERS) {
    return false;
  }
  if (candidate.infant > candidate.adult) {
    return false;
  }
  return true;
}

function isSegmentList(value: unknown): value is RepriceTokenSegment[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REPRICE_SEGMENTS) {
    return false;
  }
  const seenFlightIds = new Set<number>();
  return value.every((item: unknown) => {
    if (!item || typeof item !== 'object') {
      return false;
    }
    const segment = item as Record<string, unknown>;
    if (
      !isPositiveSafeInteger(segment.flightId) ||
      !isPositiveSafeInteger(segment.fareClassId)
    ) {
      return false;
    }
    if (seenFlightIds.has(segment.flightId)) {
      return false;
    }
    seenFlightIds.add(segment.flightId);
    return true;
  });
}

function getRepriceTokenSecret(): string | Buffer {
  if (env.JWT_REPRICE_SECRET) {
    return env.JWT_REPRICE_SECRET;
  }
  return crypto
    .createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update('fbs:reprice-token:v1')
    .digest();
}

function buildInvalidTokenError(
  reasonKey: 'flight.errors.repriceTokenExpired' | 'flight.errors.repriceTokenInvalid',
  locale: SupportedLocale,
): AppError {
  return new AppError({
    statusCode: 400,
    code: 'VALIDATION_FAILED',
    details: [
      {
        field: 'repriceToken',
        reason: i18next.t(reasonKey, { lng: locale }),
      },
    ],
  });
}

export class RepriceTokenService {
  sign(params: SignRepriceTokenParams): { token: string; expiresAt: Date } {
    const { segments, passengers, totalAmount, isInternational } = params;
    if (!isSegmentList(segments)) {
      throw new RangeError('segments must contain 1 to 5 valid flightId/fareClassId entries');
    }
    if (!isPassengerCounts(passengers)) {
      throw new RangeError('passengers must satisfy BR-02 and BR-03 passenger rules');
    }
    if (!isNonNegativeSafeInteger(totalAmount)) {
      throw new RangeError('totalAmount must be a non-negative safe integer');
    }
    if (typeof isInternational !== 'boolean') {
      throw new RangeError('isInternational must be a boolean');
    }

    const firstSegment = segments[0];
    if (!firstSegment) {
      throw new RangeError('At least one reprice segment is required to sign a token');
    }

    const issuedAtSeconds = Math.floor((params.now ?? new Date()).getTime() / 1000);
    const payload: RepriceTokenPayload = {
      type: REPRICE_TOKEN_TYPE,
      jti: crypto.randomUUID(),
      flightId: firstSegment.flightId,
      fareClassId: firstSegment.fareClassId,
      segments: segments.map((segment) => ({
        flightId: segment.flightId,
        fareClassId: segment.fareClassId,
      })),
      passengers: {
        adult: passengers.adult,
        child: passengers.child,
        infant: passengers.infant,
      },
      totalAmount,
      isInternational,
      iat: issuedAtSeconds,
      exp: issuedAtSeconds + REPRICE_TOKEN_TTL_SECONDS,
    };

    const token = jwt.sign(payload, getRepriceTokenSecret(), {
      algorithm: 'HS256',
    });

    return {
      token,
      expiresAt: new Date(payload.exp * 1000),
    };
  }

  verify(token: string, locale: SupportedLocale = 'vi'): RepriceTokenPayload {
    let decoded: string | jwt.JwtPayload;
    try {
      decoded = jwt.verify(token, getRepriceTokenSecret(), { algorithms: ['HS256'] });
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw buildInvalidTokenError('flight.errors.repriceTokenExpired', locale);
      }
      throw buildInvalidTokenError('flight.errors.repriceTokenInvalid', locale);
    }

    if (!decoded || typeof decoded === 'string' || decoded.type !== REPRICE_TOKEN_TYPE) {
      throw buildInvalidTokenError('flight.errors.repriceTokenInvalid', locale);
    }

    const payload = decoded as Partial<RepriceTokenPayload>;
    const hasValidIdentity =
      typeof payload.jti === 'string' &&
      payload.jti.trim().length > 0 &&
      isPositiveSafeInteger(payload.flightId) &&
      isPositiveSafeInteger(payload.fareClassId);
    const hasValidSegments =
      isSegmentList(payload.segments) &&
      payload.segments[0]?.flightId === payload.flightId &&
      payload.segments[0]?.fareClassId === payload.fareClassId;
    const hasValidTimes =
      typeof payload.iat === 'number' &&
      Number.isSafeInteger(payload.iat) &&
      typeof payload.exp === 'number' &&
      Number.isSafeInteger(payload.exp);

    if (
      !hasValidIdentity ||
      !hasValidSegments ||
      !isPassengerCounts(payload.passengers) ||
      !isNonNegativeSafeInteger(payload.totalAmount) ||
      typeof payload.isInternational !== 'boolean' ||
      !hasValidTimes
    ) {
      throw buildInvalidTokenError('flight.errors.repriceTokenInvalid', locale);
    }

    return payload as RepriceTokenPayload;
  }
}

export const repriceTokenService = new RepriceTokenService();
