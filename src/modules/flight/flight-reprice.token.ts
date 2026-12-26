import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { AppError } from '../common/apiResponse.js';

export const REPRICE_TOKEN_TTL_SECONDS = 15 * 60;
export const REPRICE_TOKEN_TYPE = 'reprice';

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
  return (
    isNonNegativeSafeInteger(candidate.adult) &&
    candidate.adult >= 1 &&
    isNonNegativeSafeInteger(candidate.child) &&
    isNonNegativeSafeInteger(candidate.infant)
  );
}

function isSegmentList(value: unknown): value is RepriceTokenSegment[] {
  if (!Array.isArray(value) || value.length === 0) {
    return false;
  }
  return value.every((item: unknown) => {
    if (!item || typeof item !== 'object') {
      return false;
    }
    const segment = item as Record<string, unknown>;
    return (
      isPositiveSafeInteger(segment.flightId) && isPositiveSafeInteger(segment.fareClassId)
    );
  });
}

export class RepriceTokenService {
  sign(params: SignRepriceTokenParams): { token: string; expiresAt: Date } {
    const { segments, passengers, totalAmount, isInternational } = params;
    const firstSegment = segments[0];
    if (!firstSegment) {
      throw new RangeError('At least one reprice segment is required to sign a token');
    }
    if (!isNonNegativeSafeInteger(totalAmount)) {
      throw new RangeError('totalAmount must be a non-negative safe integer');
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

    const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
    });

    return {
      token,
      expiresAt: new Date(payload.exp * 1000),
    };
  }

  verify(token: string): RepriceTokenPayload {
    let decoded: string | jwt.JwtPayload;
    try {
      decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError({ statusCode: 401, code: 'TOKEN_EXPIRED' });
      }
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    if (!decoded || typeof decoded === 'string' || decoded.type !== REPRICE_TOKEN_TYPE) {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    const payload = decoded as Partial<RepriceTokenPayload>;
    if (
      typeof payload.jti !== 'string' ||
      !isPositiveSafeInteger(payload.flightId) ||
      !isPositiveSafeInteger(payload.fareClassId) ||
      !isSegmentList(payload.segments) ||
      payload.segments[0]?.flightId !== payload.flightId ||
      payload.segments[0]?.fareClassId !== payload.fareClassId ||
      !isPassengerCounts(payload.passengers) ||
      !isNonNegativeSafeInteger(payload.totalAmount) ||
      typeof payload.isInternational !== 'boolean' ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    return payload as RepriceTokenPayload;
  }
}

export const repriceTokenService = new RepriceTokenService();
