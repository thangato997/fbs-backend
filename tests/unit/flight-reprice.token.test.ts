import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { env, parseEnv } from '../../src/config/env.js';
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

function expectAppError(
  fn: () => unknown,
  statusCode: number,
  code: string,
): AppError {
  try {
    fn();
    expect.fail('Expected function to throw AppError');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.statusCode).toBe(statusCode);
    expect(appError.code).toBe(code);
    return appError;
  }
}

function buildProdEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://fbs-web.vn',
    ENCRYPTION_KEY: 'a'.repeat(64),
    DB_PASSWORD: 'strong-prod-password',
    JWT_ACCESS_SECRET: 'prod-access-secret-value-at-least-32-chars',
    JWT_REFRESH_SECRET: 'prod-refresh-secret-value-at-least-32-chars',
    FLIGHT_MVP_SERVICE_FEE_VND: '0',
    VNPAY_TMN_CODE: 'PRODTMN01',
    VNPAY_HASH_SECRET: 'prod-vnpay-hash-secret-at-least-32-chars',
    ...overrides,
  };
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

  it('rejects a tampered token with 400 VALIDATION_FAILED on field repriceToken', () => {
    const { token } = tokenService.sign(signParams);
    const tampered = `${token.slice(0, -2)}xx`;
    const error = expectAppError(
      () => tokenService.verify(tampered),
      400,
      'VALIDATION_FAILED',
    );
    expect(error.details?.[0]?.field).toBe('repriceToken');
    expect(error.details?.[0]?.reason).toContain('không hợp lệ');
  });

  it('rejects an expired token with 400 VALIDATION_FAILED on field repriceToken', () => {
    const expiredNow = new Date(Date.now() - (REPRICE_TOKEN_TTL_SECONDS + 5) * 1000);
    const { token } = tokenService.sign({ ...signParams, now: expiredNow });
    const error = expectAppError(
      () => tokenService.verify(token),
      400,
      'VALIDATION_FAILED',
    );
    expect(error.details?.[0]?.field).toBe('repriceToken');
    expect(error.details?.[0]?.reason).toContain('hết hạn');
  });

  it('rejects an access token and wrong token type with 400 VALIDATION_FAILED', () => {
    const accessToken = jwtService.signAccessToken({
      id: 42,
      email: 'member@fbs.local',
      role: UserRole.MEMBER,
    });
    const accessError = expectAppError(
      () => tokenService.verify(accessToken),
      400,
      'VALIDATION_FAILED',
    );
    expect(accessError.details?.[0]?.field).toBe('repriceToken');

    const wrongTypeToken = jwt.sign(
      { type: 'other', flightId: 10, fareClassId: 100, jti: 'x' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: 60 },
    );
    const wrongTypeError = expectAppError(
      () => tokenService.verify(wrongTypeToken),
      400,
      'VALIDATION_FAILED',
    );
    expect(wrongTypeError.details?.[0]?.field).toBe('repriceToken');
  });

  it('rejects a token forged with JWT_ACCESS_SECRET and type reprice (key separation)', () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const forgedToken = jwt.sign(
      {
        type: 'reprice',
        jti: 'forged-jti',
        flightId: 10,
        fareClassId: 100,
        segments: [{ flightId: 10, fareClassId: 100 }],
        passengers: { adult: 1, child: 0, infant: 0 },
        totalAmount: 2030000,
        isInternational: false,
        iat: nowSeconds,
        exp: nowSeconds + 15 * 60,
      },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256' },
    );

    const error = expectAppError(
      () => tokenService.verify(forgedToken),
      400,
      'VALIDATION_FAILED',
    );
    expect(error.details?.[0]?.field).toBe('repriceToken');
    expect(error.details?.[0]?.reason).toContain('không hợp lệ');
  });

  it('rejects an access token verifier from accepting a reprice token', () => {
    const { token } = tokenService.sign(signParams);
    expectAppError(() => jwtService.verifyAccessToken(token), 401, 'UNAUTHORIZED');
  });

  it('throws RangeError for invalid sign inputs (segments, passengers, totalAmount)', () => {
    expect(() => tokenService.sign({ ...signParams, segments: [] })).toThrow(RangeError);
    expect(() =>
      tokenService.sign({
        ...signParams,
        segments: Array.from({ length: 6 }, (_, index) => ({
          flightId: index + 1,
          fareClassId: index + 100,
        })),
      }),
    ).toThrow(RangeError);
    expect(() =>
      tokenService.sign({
        ...signParams,
        segments: [
          { flightId: 10, fareClassId: 100 },
          { flightId: 10, fareClassId: 101 },
        ],
      }),
    ).toThrow(RangeError);
    expect(() =>
      tokenService.sign({
        ...signParams,
        passengers: { adult: 1, child: 0, infant: 2 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      tokenService.sign({
        ...signParams,
        passengers: { adult: 6, child: 4, infant: 0 },
      }),
    ).toThrow(RangeError);
    expect(() => tokenService.sign({ ...signParams, totalAmount: -1 })).toThrow(RangeError);
  });

  it('validates optional JWT_REPRICE_SECRET configuration', () => {
    expect(parseEnv({ NODE_ENV: 'test' }).JWT_REPRICE_SECRET).toBeUndefined();
    expect(parseEnv({ NODE_ENV: 'test', JWT_REPRICE_SECRET: '' }).JWT_REPRICE_SECRET).toBeUndefined();
    expect(parseEnv({ NODE_ENV: 'test', JWT_REPRICE_SECRET: '   ' }).JWT_REPRICE_SECRET).toBeUndefined();
    expect(() =>
      parseEnv({ NODE_ENV: 'test', JWT_REPRICE_SECRET: 'too-short' }),
    ).toThrow(/JWT_REPRICE_SECRET/);

    const validSecret = 'reprice-secret-value-with-at-least-32-chars';
    const parsedProd = parseEnv(
      buildProdEnv({ JWT_REPRICE_SECRET: validSecret }),
    );
    expect(parsedProd.JWT_REPRICE_SECRET).toBe(validSecret);

    expect(() =>
      parseEnv(buildProdEnv({ JWT_REPRICE_SECRET: 'short-but-16plus' })),
    ).toThrow(/JWT_REPRICE_SECRET/);
    expect(() =>
      parseEnv(
        buildProdEnv({
          JWT_REPRICE_SECRET: 'prod-access-secret-value-at-least-32-chars',
        }),
      ),
    ).toThrow(/JWT_REPRICE_SECRET/);
    expect(() =>
      parseEnv(
        buildProdEnv({
          JWT_REPRICE_SECRET: 'prod-refresh-secret-value-at-least-32-chars',
        }),
      ),
    ).toThrow(/JWT_REPRICE_SECRET/);
  });
});
