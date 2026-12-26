import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { UserRole } from '../../src/database/models/User.model.js';
import { AppError } from '../../src/modules/common/apiResponse.js';
import { jwtService } from '../../src/modules/auth/jwt.service.js';
import {
  REPRICE_TOKEN_TTL_SECONDS,
  type RepriceTokenPayload,
  RepriceTokenService,
} from '../../src/modules/flight/flight-reprice.token.js';

const tokenService = new RepriceTokenService();

const signParams = {
  segments: [{ flightId: 10, fareClassId: 100 }],
  passengers: { adult: 2, child: 1, infant: 1 },
  totalAmount: 6052500,
  isInternational: true,
};

function expectAppError(fn: () => unknown, statusCode: number, code: string): void {
  try {
    fn();
    expect.fail('Expected function to throw AppError');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(statusCode);
    expect((error as AppError).code).toBe(code);
  }
}

describe('RepriceTokenService', () => {
  it('signs a 15-minute JWT containing the required reprice claims', () => {
    const now = new Date('2026-12-25T02:00:00.000Z');
    const { token, expiresAt } = tokenService.sign({ ...signParams, now });

    const decoded = jwt.decode(token) as RepriceTokenPayload;
    expect(decoded.type).toBe('reprice');
    expect(decoded.flightId).toBe(10);
    expect(decoded.fareClassId).toBe(100);
    expect(decoded.segments).toEqual([{ flightId: 10, fareClassId: 100 }]);
    expect(decoded.passengers).toEqual({ adult: 2, child: 1, infant: 1 });
    expect(decoded.totalAmount).toBe(6052500);
    expect(decoded.isInternational).toBe(true);
    expect(decoded.exp - decoded.iat).toBe(REPRICE_TOKEN_TTL_SECONDS);
    expect(REPRICE_TOKEN_TTL_SECONDS).toBe(15 * 60);
    expect(expiresAt.toISOString()).toBe(
      new Date(now.getTime() + REPRICE_TOKEN_TTL_SECONDS * 1000).toISOString(),
    );
  });

  it('stores the first segment as top-level flightId/fareClassId for multi-segment itineraries', () => {
    const { token } = tokenService.sign({
      ...signParams,
      segments: [
        { flightId: 10, fareClassId: 100 },
        { flightId: 11, fareClassId: 200 },
      ],
      now: new Date(),
    });
    const decoded = jwt.decode(token) as RepriceTokenPayload;
    expect(decoded.flightId).toBe(10);
    expect(decoded.fareClassId).toBe(100);
    expect(decoded.segments).toHaveLength(2);
  });

  it('verifies a valid reprice token and returns its payload', () => {
    const { token } = tokenService.sign(signParams);
    const payload = tokenService.verify(token);
    expect(payload.flightId).toBe(10);
    expect(payload.fareClassId).toBe(100);
    expect(payload.passengers).toEqual({ adult: 2, child: 1, infant: 1 });
    expect(payload.totalAmount).toBe(6052500);
    expect(payload.isInternational).toBe(true);
  });

  it('rejects a tampered token as UNAUTHORIZED', () => {
    const { token } = tokenService.sign(signParams);
    const tampered = `${token.slice(0, -2)}xx`;
    expectAppError(() => tokenService.verify(tampered), 401, 'UNAUTHORIZED');
  });

  it('rejects an expired token as TOKEN_EXPIRED', () => {
    const expiredNow = new Date(Date.now() - (REPRICE_TOKEN_TTL_SECONDS + 5) * 1000);
    const { token } = tokenService.sign({ ...signParams, now: expiredNow });
    expectAppError(() => tokenService.verify(token), 401, 'TOKEN_EXPIRED');
  });

  it('rejects an access token and wrong token type as UNAUTHORIZED', () => {
    const accessToken = jwtService.signAccessToken({
      id: 42,
      email: 'member@fbs.local',
      role: UserRole.MEMBER,
    });
    expectAppError(() => tokenService.verify(accessToken), 401, 'UNAUTHORIZED');

    const wrongTypeToken = jwt.sign(
      { type: 'other', flightId: 10, fareClassId: 100, jti: 'x' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: 60 },
    );
    expectAppError(() => tokenService.verify(wrongTypeToken), 401, 'UNAUTHORIZED');
  });

  it('rejects an access token verifier from accepting a reprice token', () => {
    const { token } = tokenService.sign(signParams);
    expectAppError(() => jwtService.verifyAccessToken(token), 401, 'UNAUTHORIZED');
  });

  it('throws RangeError for missing segments or invalid totalAmount', () => {
    expect(() => tokenService.sign({ ...signParams, segments: [] })).toThrow(RangeError);
    expect(() => tokenService.sign({ ...signParams, totalAmount: -1 })).toThrow(RangeError);
  });
});
