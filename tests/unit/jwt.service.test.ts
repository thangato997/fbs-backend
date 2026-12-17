import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { UserRole } from '../../src/database/models/User.model.js';
import { jwtService } from '../../src/modules/auth/jwt.service.js';
import { AppError } from '../../src/modules/common/apiResponse.js';

describe('JwtService (BE-04)', () => {
  const sampleUser = {
    id: 42,
    email: 'member@fbs.local',
    role: UserRole.MEMBER,
  };

  it('signs and verifies an access token with user claims', () => {
    const token = jwtService.signAccessToken(sampleUser);
    const payload = jwtService.verifyAccessToken(token);

    expect(payload.sub).toBe(42);
    expect(payload.email).toBe('member@fbs.local');
    expect(payload.role).toBe(UserRole.MEMBER);
    expect(payload.type).toBe('access');
  });

  it('issues unique access tokens with a jti for the same user within the same second', () => {
    const first = jwtService.signAccessToken(sampleUser);
    const second = jwtService.signAccessToken(sampleUser);

    expect(first).not.toBe(second);
    const firstPayload = jwtService.verifyAccessToken(first);
    const secondPayload = jwtService.verifyAccessToken(second);
    expect(firstPayload.jti).toBeTruthy();
    expect(firstPayload.jti).not.toBe(secondPayload.jti);
  });

  it('keeps accepting access tokens issued before the jti claim was added', () => {
    const legacyToken = jwt.sign(
      { sub: 42, email: 'member@fbs.local', role: UserRole.MEMBER, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: 60 },
    );

    const payload = jwtService.verifyAccessToken(legacyToken);
    expect(payload.sub).toBe(42);
    expect(payload.jti).toBeUndefined();
  });

  it('rejects access tokens without an exp claim', () => {
    const tokenWithoutExp = jwt.sign(
      {
        sub: 42,
        email: 'member@fbs.local',
        role: UserRole.MEMBER,
        type: 'access',
        jti: 'legacy-no-exp',
      },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256' },
    );

    expect(() => jwtService.verifyAccessToken(tokenWithoutExp)).toThrowError(AppError);
    try {
      jwtService.verifyAccessToken(tokenWithoutExp);
      expect.fail('Expected verifyAccessToken to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(401);
      expect((error as AppError).code).toBe('UNAUTHORIZED');
    }
  });

  it('signs unique refresh tokens with 7-day expiry', () => {
    const first = jwtService.signRefreshToken(sampleUser);
    const second = jwtService.signRefreshToken(sampleUser);

    expect(first.token).not.toBe(second.token);
    expect(first.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 3600 * 1000);

    const payload = jwtService.verifyRefreshToken(first.token);
    expect(payload.sub).toBe(42);
    expect(payload.type).toBe('refresh');
    expect(payload.jti).toBeTruthy();
  });

  it('rejects refresh token when verifying as access token', () => {
    const { token } = jwtService.signRefreshToken(sampleUser);

    expect(() => jwtService.verifyAccessToken(token)).toThrowError(AppError);
    try {
      jwtService.verifyAccessToken(token);
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(401);
      expect((error as AppError).code).toBe('UNAUTHORIZED');
    }
  });

  it('throws TOKEN_EXPIRED for expired tokens', () => {
    const expired = jwt.sign(
      { sub: 42, email: 'member@fbs.local', role: UserRole.MEMBER, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: -10 },
    );

    try {
      jwtService.verifyAccessToken(expired);
      expect.fail('Expected verifyAccessToken to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(401);
      expect((error as AppError).code).toBe('TOKEN_EXPIRED');
    }
  });

  it('hashes tokens deterministically with SHA-256', () => {
    const h1 = jwtService.hashToken('sample-refresh-token');
    const h2 = jwtService.hashToken('sample-refresh-token');

    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });
});
