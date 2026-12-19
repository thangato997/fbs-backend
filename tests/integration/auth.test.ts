import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { UniqueConstraintError } from 'sequelize';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { logger } from '../../src/config/logger.js';
import { redis } from '../../src/config/redis.js';
import {
  auditLogRepository,
  AuthTokenType,
  authTokenRepository,
  sequelize,
  type User,
  UserRole,
  UserStatus,
  userRepository,
} from '../../src/database/index.js';
import { jwtService } from '../../src/modules/auth/jwt.service.js';
import { mailService } from '../../src/modules/common/mail.service.js';

interface MockUserRecord {
  id: number;
  email: string;
  phone: string | null;
  passwordHash: string;
  fullName: string;
  role: UserRole;
  status: UserStatus;
  failedAttempts: number;
  lockedUntil: Date | null;
  loyaltyPoints: number;
  createdAt: Date;
}

interface MockTokenRecord {
  id: number;
  userId: number;
  tokenType: AuthTokenType;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
}

describe('Auth & RBAC endpoints (BE-04)', () => {
  const app = createApp();
  let users: MockUserRecord[] = [];
  let tokens: MockTokenRecord[] = [];
  let redisStore = new Map<string, number>();
  let redisTtlStore = new Map<string, number>();
  let nextUserId = 1;
  let nextTokenId = 1;

  beforeEach(() => {
    vi.restoreAllMocks();
    users = [];
    tokens = [];
    redisStore = new Map<string, number>();
    redisTtlStore = new Map<string, number>();
    nextUserId = 1;
    nextTokenId = 1;

    vi.spyOn(redis, 'incr').mockImplementation(async (key: string | Buffer) => {
      const k = String(key);
      const next = (redisStore.get(k) ?? 0) + 1;
      redisStore.set(k, next);
      return next;
    });
    vi.spyOn(redis, 'expire').mockResolvedValue(1);
    vi.spyOn(redis, 'get').mockImplementation(async (key: string | Buffer) => {
      const val = redisStore.get(String(key));
      return val !== undefined ? String(val) : null;
    });
    vi.spyOn(redis, 'del').mockImplementation((async (...keys: unknown[]) => {
      let deleted = 0;
      for (const k of keys.flat()) {
        if (redisStore.delete(String(k))) {
          deleted += 1;
        }
      }
      return deleted;
    }) as typeof redis.del);
    vi.spyOn(redis, 'set').mockImplementation((async (...args: unknown[]) => {
      const [rawKey, rawValue, ttlMode, rawTtl] = args;
      const key = String(rawKey);
      if (rawValue === null) {
        redisStore.delete(key);
        redisTtlStore.delete(key);
        return null;
      }
      redisStore.set(key, Number(rawValue));
      if (ttlMode === 'EX' && typeof rawTtl === 'number') {
        redisTtlStore.set(key, rawTtl);
      } else {
        redisTtlStore.delete(key);
      }
      return 'OK';
    }) as typeof redis.set);

    vi.spyOn(mailService, 'sendOtpEmail').mockResolvedValue(true);
    vi.spyOn(mailService, 'sendPasswordResetEmail').mockResolvedValue(true);
    vi.spyOn(auditLogRepository, 'append').mockResolvedValue({} as never);

    vi.spyOn(sequelize, 'transaction').mockImplementation((async (
      ...args: unknown[]
    ): Promise<unknown> => {
      const callback = (typeof args[0] === 'function' ? args[0] : args[1]) as (
        tx: { LOCK: { UPDATE: string } },
      ) => Promise<unknown>;
      return callback({ LOCK: { UPDATE: 'UPDATE' } });
    }) as typeof sequelize.transaction);

    vi.spyOn(userRepository, 'findByEmail').mockImplementation(async (email) => {
      return (users.find((u) => u.email === email) as unknown as User) ?? null;
    });

    vi.spyOn(userRepository, 'findByPhone').mockImplementation(async (phone) => {
      return (users.find((u) => u.phone === phone) as unknown as User) ?? null;
    });

    vi.spyOn(userRepository, 'findById').mockImplementation(async (id) => {
      return (users.find((u) => u.id === Number(id)) as unknown as User) ?? null;
    });

    vi.spyOn(userRepository, 'create').mockImplementation(async (values) => {
      const record: MockUserRecord = {
        id: nextUserId++,
        email: values.email as string,
        phone: (values.phone as string | null) ?? null,
        passwordHash: values.passwordHash as string,
        fullName: values.fullName as string,
        role: (values.role as UserRole) ?? UserRole.MEMBER,
        status: (values.status as UserStatus) ?? UserStatus.PENDING_VERIFY,
        failedAttempts: Number(values.failedAttempts ?? 0),
        lockedUntil: (values.lockedUntil as Date | null) ?? null,
        loyaltyPoints: Number(values.loyaltyPoints ?? 0),
        createdAt: new Date('2026-01-15T08:00:00.000Z'),
      };
      users.push(record);
      return record as unknown as User;
    });

    vi.spyOn(userRepository, 'updateWhere').mockImplementation(async (values, where) => {
      const id = (where as { id?: number }).id;
      const target = users.find((u) => u.id === Number(id));
      if (!target) {
        return 0;
      }
      Object.assign(target, values);
      return 1;
    });

    vi.spyOn(authTokenRepository, 'create').mockImplementation(async (values) => {
      const record: MockTokenRecord = {
        id: nextTokenId++,
        userId: Number(values.userId),
        tokenType: values.tokenType as AuthTokenType,
        tokenHash: values.tokenHash as string,
        expiresAt: values.expiresAt as Date,
        usedAt: null,
        revokedAt: null,
      };
      tokens.push(record);
      return record as never;
    });

    vi.spyOn(authTokenRepository, 'findActiveToken').mockImplementation(
      async (tokenHash, tokenType) => {
        const now = Date.now();
        const found = tokens.find(
          (t) =>
            t.tokenHash === tokenHash &&
            t.tokenType === tokenType &&
            t.usedAt === null &&
            t.revokedAt === null &&
            t.expiresAt.getTime() > now,
        );
        return (found as never) ?? null;
      },
    );

    vi.spyOn(authTokenRepository, 'updateWhere').mockImplementation(async (values, where) => {
      const id = (where as { id?: number }).id;
      const target = tokens.find((t) => t.id === Number(id) && t.usedAt === null && t.revokedAt === null);
      if (!target) {
        return 0;
      }
      Object.assign(target, values);
      return 1;
    });

    vi.spyOn(authTokenRepository, 'findActiveByUserAndType').mockImplementation(
      async (userId, tokenType) => {
        const now = Date.now();
        return tokens.filter(
          (t) =>
            t.userId === Number(userId) &&
            t.tokenType === tokenType &&
            t.usedAt === null &&
            t.revokedAt === null &&
            t.expiresAt.getTime() > now,
        ) as never;
      },
    );

    vi.spyOn(authTokenRepository, 'findOne').mockImplementation(async (where) => {
      const w = where as { userId?: number; tokenHash?: string; tokenType?: AuthTokenType };
      const found = tokens.find(
        (t) =>
          (w.userId === undefined || t.userId === Number(w.userId)) &&
          t.tokenHash === w.tokenHash &&
          t.tokenType === w.tokenType,
      );
      return (found as never) ?? null;
    });

    vi.spyOn(authTokenRepository, 'revokeAllForUser').mockImplementation(
      async (userId, tokenType) => {
        const now = new Date();
        let count = 0;
        for (const t of tokens) {
          if (t.userId === Number(userId) && t.tokenType === tokenType && t.revokedAt === null) {
            t.revokedAt = now;
            count += 1;
          }
        }
        return count;
      },
    );
  });

  async function seedUser(overrides: Partial<MockUserRecord> = {}): Promise<MockUserRecord> {
    const passwordHash = await bcrypt.hash('Password@123', 4);
    const record: MockUserRecord = {
      id: nextUserId++,
      email: 'an.nguyen@email.com',
      phone: '0909888684',
      passwordHash,
      fullName: 'Nguyễn Văn An',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      failedAttempts: 0,
      lockedUntil: null,
      loyaltyPoints: 1200,
      createdAt: new Date('2026-01-15T08:00:00.000Z'),
      ...overrides,
    };
    users.push(record);
    return record;
  }

  describe('POST /api/v1/auth/register', () => {
    it('registers a new member, hashes password with bcrypt, stores OTP hash, sends email, logs dev OTP, and returns 201', async () => {
      const loggerSpy = vi.spyOn(logger, 'info');

      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'NewUser@Example.com',
        phone: '0909888684',
        fullName: 'Nguyễn Văn An',
        password: 'Password@123',
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({
        identifier: 'newuser@example.com',
        maskedDestination: 'ne***@example.com',
        channel: 'EMAIL',
        otpExpiresInSeconds: 180,
        maxAttemptsPerHour: 5,
        attemptsRemainingInHour: 4,
      });

      expect(users).toHaveLength(1);
      const createdUser = users[0]!;
      expect(createdUser.email).toBe('newuser@example.com');
      expect(createdUser.status).toBe(UserStatus.PENDING_VERIFY);
      expect(createdUser.role).toBe(UserRole.MEMBER);
      expect(createdUser.passwordHash).not.toBe('Password@123');
      expect(await bcrypt.compare('Password@123', createdUser.passwordHash)).toBe(true);

      expect(tokens).toHaveLength(1);
      expect(tokens[0]!.tokenType).toBe(AuthTokenType.OTP_VERIFY);

      expect(mailService.sendOtpEmail).toHaveBeenCalledTimes(1);
      const [sentTo, sentOtp] = (mailService.sendOtpEmail as ReturnType<typeof vi.fn>).mock.calls[0] as [
        string,
        string,
        number,
      ];
      expect(sentTo).toBe('newuser@example.com');
      expect(sentOtp).toMatch(/^\d{6}$/);
      expect(loggerSpy).toHaveBeenCalledWith(
        { email: 'newuser@example.com' },
        `[DEV OTP] Verification code for newuser@example.com: ${sentOtp}`,
      );
    });

    it('rejects duplicate email with 400 VALIDATION_FAILED', async () => {
      await seedUser({ email: 'dup@example.com', phone: '0901111111' });

      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'dup@example.com',
        phone: '0902222222',
        fullName: 'Test User',
        password: 'Password@123',
      });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('rejects weak password with 400 VALIDATION_FAILED', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'weak@example.com',
        phone: '0903333333',
        fullName: 'Weak Pass',
        password: 'password',
      });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('POST /api/v1/auth/login & lockout', () => {
    it('logs in active user and returns JWT access + refresh tokens', async () => {
      await seedUser();

      const res = await request(app).post('/api/v1/auth/login').send({
        identifier: 'an.nguyen@email.com',
        password: 'Password@123',
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.tokenType).toBe('Bearer');
      expect(res.body.data.expiresIn).toBe(3600);
      expect(res.body.data.accessToken).toBeTruthy();
      expect(res.body.data.refreshToken).toBeTruthy();
      expect(res.body.data.user).toEqual({
        id: 1,
        email: 'an.nguyen@email.com',
        phone: '0909888684',
        fullName: 'Nguyễn Văn An',
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
        loyaltyPoints: 1200,
      });

      expect(tokens).toHaveLength(1);
      expect(tokens[0]!.tokenType).toBe(AuthTokenType.REFRESH);
      expect(tokens[0]!.tokenHash).toBe(jwtService.hashToken(res.body.data.refreshToken));
    });

    it('locks account for 15 minutes after 5 failed attempts and returns HTTP 423 ACCOUNT_LOCKED on 6th attempt', async () => {
      const user = await seedUser();

      for (let i = 1; i <= 5; i += 1) {
        const res = await request(app).post('/api/v1/auth/login').send({
          identifier: 'an.nguyen@email.com',
          password: 'WrongPassword@1',
        });
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHORIZED');
        expect(user.failedAttempts).toBe(i);
      }

      expect(user.status).toBe(UserStatus.LOCKED);
      expect(user.lockedUntil).not.toBeNull();
      expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);

      const sixthRes = await request(app).post('/api/v1/auth/login').send({
        identifier: 'an.nguyen@email.com',
        password: 'Password@123',
      });

      expect(sixthRes.status).toBe(423);
      expect(sixthRes.body.success).toBe(false);
      expect(sixthRes.body.error.code).toBe('ACCOUNT_LOCKED');
    });
  });

  describe('POST /api/v1/auth/refresh', () => {
    it('rotates refresh token and rejects reuse of old refresh token', async () => {
      await seedUser();

      const loginRes = await request(app).post('/api/v1/auth/login').send({
        identifier: '0909888684',
        password: 'Password@123',
      });

      const oldRefreshToken = loginRes.body.data.refreshToken as string;

      const refreshRes = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: oldRefreshToken });

      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.success).toBe(true);
      expect(refreshRes.body.data.accessToken).toBeTruthy();
      expect(refreshRes.body.data.refreshToken).toBeTruthy();
      expect(refreshRes.body.data.refreshToken).not.toBe(oldRefreshToken);

      const reuseRes = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: oldRefreshToken });

      expect(reuseRes.status).toBe(401);
      expect(reuseRes.body.error.code).toBe('UNAUTHORIZED');

      // Replay detection must revoke all active refresh tokens for that user
      const newRefreshToken = refreshRes.body.data.refreshToken as string;
      const followUpRes = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: newRefreshToken });
      expect(followUpRes.status).toBe(401);
      expect(followUpRes.body.error.code).toBe('UNAUTHORIZED');
    });

    it('revokes all refresh tokens for the user when marking an active token as used reports no change', async () => {
      const user = await seedUser();

      const firstLogin = await request(app).post('/api/v1/auth/login').send({
        identifier: 'an.nguyen@email.com',
        password: 'Password@123',
      });
      const secondLogin = await request(app).post('/api/v1/auth/login').send({
        identifier: '0909888684',
        password: 'Password@123',
      });
      const firstRefreshToken = firstLogin.body.data.refreshToken as string;
      const secondRefreshToken = secondLogin.body.data.refreshToken as string;

      vi.spyOn(authTokenRepository, 'updateWhere').mockResolvedValueOnce(0);

      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: firstRefreshToken });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');

      const activeRefreshTokens = tokens.filter(
        (token) =>
          token.userId === user.id &&
          token.tokenType === AuthTokenType.REFRESH &&
          token.revokedAt === null,
      );
      expect(activeRefreshTokens).toHaveLength(0);

      const followUp = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: secondRefreshToken });
      expect(followUp.status).toBe(401);
    });
  });

  describe('Edge cases (phone normalization, status, lockout expiry & UniqueConstraintError)', () => {
    it('normalizes +84 phone numbers to 0xxxxxxxxx on register and login', async () => {
      const regRes = await request(app).post('/api/v1/auth/register').send({
        email: 'vnphone@example.com',
        phone: '+84909888684',
        fullName: 'Trần Văn Bình',
        password: 'Password@123',
      });

      expect(regRes.status).toBe(201);
      expect(regRes.body.data.identifier).toBe('vnphone@example.com');
      expect(users[0]!.phone).toBe('0909888684');

      users[0]!.status = UserStatus.ACTIVE;

      const loginWith84 = await request(app).post('/api/v1/auth/login').send({
        identifier: '+84909888684',
        password: 'Password@123',
      });
      expect(loginWith84.status).toBe(200);
      expect(loginWith84.body.data.user.phone).toBe('0909888684');
    });

    it('rejects malformed +840 phone number and duplicate phone on register', async () => {
      const badRes = await request(app).post('/api/v1/auth/register').send({
        email: 'badphone@example.com',
        phone: '+840909888684',
        fullName: 'Bad Phone',
        password: 'Password@123',
      });
      expect(badRes.status).toBe(400);
      expect(badRes.body.error.code).toBe('VALIDATION_FAILED');

      await seedUser({ email: 'u1@example.com', phone: '0909888684' });
      const dupPhoneRes = await request(app).post('/api/v1/auth/register').send({
        email: 'u2@example.com',
        phone: '+84909888684',
        fullName: 'Dup Phone',
        password: 'Password@123',
      });
      expect(dupPhoneRes.status).toBe(400);
      expect(dupPhoneRes.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('maps concurrent UniqueConstraintError on register to 400 VALIDATION_FAILED', async () => {
      vi.spyOn(userRepository, 'create').mockRejectedValueOnce(
        new UniqueConstraintError({ fields: { email: 'race@example.com' } }),
      );

      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'race@example.com',
        phone: '0909111222',
        fullName: 'Race User',
        password: 'Password@123',
      });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('rejects login for PENDING_VERIFY and DISABLED accounts with 401 UNAUTHORIZED', async () => {
      await seedUser({ email: 'pending@example.com', phone: '0901000001', status: UserStatus.PENDING_VERIFY });
      await seedUser({ email: 'disabled@example.com', phone: '0901000002', status: UserStatus.DISABLED });

      const pendingRes = await request(app).post('/api/v1/auth/login').send({
        identifier: 'pending@example.com',
        password: 'Password@123',
      });
      expect(pendingRes.status).toBe(401);
      expect(pendingRes.body.error.code).toBe('UNAUTHORIZED');
      expect(pendingRes.body.error.details).toEqual([
        { field: 'status', reason: 'Account is pending OTP verification.' },
      ]);

      const disabledRes = await request(app).post('/api/v1/auth/login').send({
        identifier: 'disabled@example.com',
        password: 'Password@123',
      });
      expect(disabledRes.status).toBe(401);
      expect(disabledRes.body.error.code).toBe('UNAUTHORIZED');
    });

    it('allows login and resets lockout counters after 15-minute lockout expires', async () => {
      const user = await seedUser({
        status: UserStatus.LOCKED,
        failedAttempts: 5,
        lockedUntil: new Date(Date.now() - 1000),
      });

      const res = await request(app).post('/api/v1/auth/login').send({
        identifier: 'an.nguyen@email.com',
        password: 'Password@123',
      });

      expect(res.status).toBe(200);
      expect(user.status).toBe(UserStatus.ACTIVE);
      expect(user.failedAttempts).toBe(0);
      expect(user.lockedUntil).toBeNull();
    });
  });

  describe('Auth & RBAC middlewares', () => {
    it('rejects unauthenticated requests to /api/v1/member/* and /api/v1/admin/* with 401', async () => {
      const memberRes = await request(app).get('/api/v1/member/profile');
      expect(memberRes.status).toBe(401);
      expect(memberRes.body.error.code).toBe('UNAUTHORIZED');

      const adminRes = await request(app).get('/api/v1/admin/bookings');
      expect(adminRes.status).toBe(401);
      expect(adminRes.body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns 403 FORBIDDEN when MEMBER calls /api/v1/admin/bookings', async () => {
      const memberToken = jwtService.signAccessToken({
        id: 10,
        email: 'member@fbs.local',
        role: UserRole.MEMBER,
      });

      const res = await request(app)
        .get('/api/v1/admin/bookings')
        .set('Authorization', `Bearer ${memberToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('enforces Bảng 3 RBAC matrix across CS_STAFF, OPS_ADMIN, and SUPER_ADMIN', async () => {
      const csToken = jwtService.signAccessToken({
        id: 20,
        email: 'cs@fbs.local',
        role: UserRole.CS_STAFF,
      });
      const opsToken = jwtService.signAccessToken({
        id: 21,
        email: 'ops@fbs.local',
        role: UserRole.OPS_ADMIN,
      });
      const superToken = jwtService.signAccessToken({
        id: 22,
        email: 'super@fbs.local',
        role: UserRole.SUPER_ADMIN,
      });

      // CS_STAFF can reach /admin/bookings (passes RBAC -> 404 from notFoundHandler),
      // but cannot mutate flights or access /admin/users (403 FORBIDDEN)
      const csBookings = await request(app)
        .get('/api/v1/admin/bookings')
        .set('Authorization', `Bearer ${csToken}`);
      expect(csBookings.status).toBe(404);

      const csCreateFlight = await request(app)
        .post('/api/v1/admin/flights')
        .set('Authorization', `Bearer ${csToken}`);
      expect(csCreateFlight.status).toBe(403);
      expect(csCreateFlight.body.error.code).toBe('FORBIDDEN');

      // CS_STAFF IS allowed to send IROPS notifications (ADM-05) -> passes RBAC (404 from notFoundHandler)
      const csIropsNotify = await request(app)
        .post('/api/v1/admin/flights/123/irops-notify')
        .set('Authorization', `Bearer ${csToken}`);
      expect(csIropsNotify.status).toBe(404);

      const csUsers = await request(app)
        .get('/api/v1/admin/users')
        .set('Authorization', `Bearer ${csToken}`);
      expect(csUsers.status).toBe(403);
      expect(csUsers.body.error.code).toBe('FORBIDDEN');

      // OPS_ADMIN can mutate flights (passes RBAC -> 404), but cannot access /admin/users (403)
const opsCreateFlight = await request(app)
        .post('/api/v1/admin/flights')
        .set('Authorization', `Bearer ${opsToken}`)
        .send({});
      expect(opsCreateFlight.status).toBe(400);
      const opsUsers = await request(app)
        .get('/api/v1/admin/users')
        .set('Authorization', `Bearer ${opsToken}`);
      expect(opsUsers.status).toBe(403);

      // SUPER_ADMIN passes RBAC on /admin/users (-> 404 from notFoundHandler)
      const superUsers = await request(app)
        .get('/api/v1/admin/users')
        .set('Authorization', `Bearer ${superToken}`);
      expect(superUsers.status).toBe(404);
    });

    it('returns 401 TOKEN_EXPIRED when access token is expired', async () => {
      const expiredToken = jwt.sign(
        { sub: 10, email: 'member@fbs.local', role: UserRole.MEMBER, type: 'access' },
        env.JWT_ACCESS_SECRET,
        { algorithm: 'HS256', expiresIn: -10 },
      );

      const res = await request(app)
        .get('/api/v1/member/profile')
        .set('Authorization', `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    });
  });

  describe('OTP Email Verification & Rate Limit (BE-04-1)', () => {
    it('verifies valid 6-digit OTP within 3 minutes, activates user, invalidates OTP, and returns AuthTokenData', async () => {
      const regRes = await request(app).post('/api/v1/auth/register').send({
        email: 'otp.user@example.com',
        phone: '0909555666',
        fullName: 'OTP User',
        password: 'Password@123',
      });
      expect(regRes.status).toBe(201);
      expect(users[0]!.status).toBe(UserStatus.PENDING_VERIFY);

      const sentOtp = (mailService.sendOtpEmail as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string;

      const verifyRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: 'otp.user@example.com',
        otpCode: sentOtp,
      });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.success).toBe(true);
      expect(verifyRes.body.data.accessToken).toBeTruthy();
      expect(verifyRes.body.data.refreshToken).toBeTruthy();
      expect(verifyRes.body.data.tokenType).toBe('Bearer');
      expect(verifyRes.body.data.user.status).toBe(UserStatus.ACTIVE);
      expect(users[0]!.status).toBe(UserStatus.ACTIVE);

      // OTP token is marked used & revoked
      const otpToken = tokens.find((t) => t.tokenType === AuthTokenType.OTP_VERIFY)!;
      expect(otpToken.usedAt).not.toBeNull();
      expect(otpToken.revokedAt).not.toBeNull();

      // Reusing the same OTP must fail with 400
      const reuseRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: 'otp.user@example.com',
        otpCode: sentOtp,
      });
      expect(reuseRes.status).toBe(400);

      // Activated user can now log in
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        identifier: 'otp.user@example.com',
        password: 'Password@123',
      });
      expect(loginRes.status).toBe(200);
    });

    it('rejects wrong or expired OTP with 400', async () => {
      await request(app).post('/api/v1/auth/register').send({
        email: 'expired.otp@example.com',
        phone: '0909777888',
        fullName: 'Expired OTP',
        password: 'Password@123',
      });

      const sentOtp = (mailService.sendOtpEmail as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string;
      const wrongOtp = sentOtp === '111111' ? '222222' : '111111';

      const wrongRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: 'expired.otp@example.com',
        otpCode: wrongOtp,
      });
      expect(wrongRes.status).toBe(400);
      expect(wrongRes.body.error.code).toBe('VALIDATION_FAILED');
      expect(users[0]!.status).toBe(UserStatus.PENDING_VERIFY);

      // Expire the stored OTP token
      tokens[0]!.expiresAt = new Date(Date.now() - 1000);
      const expiredRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: 'expired.otp@example.com',
        otpCode: sentOtp,
      });
      expect(expiredRes.status).toBe(400);
      expect(expiredRes.body.error.code).toBe('TOKEN_EXPIRED');
    });

    it('returns HTTP 429 RATE_LIMIT_EXCEEDED on 6th OTP send request within 1 hour without consuming quota on duplicates', async () => {
      await seedUser({ email: 'pending.dup@example.com', phone: '0909000099', status: UserStatus.PENDING_VERIFY });

      const dupRes = await request(app).post('/api/v1/auth/register').send({
        email: 'pending.dup@example.com',
        phone: '0909000098',
        fullName: 'Pending Dup',
        password: 'Password@123',
      });
      expect(dupRes.status).toBe(400);
      expect(dupRes.body.error.code).toBe('VALIDATION_FAILED');
      expect(redisStore.get('otp_limit:pending.dup@example.com')).toBeUndefined();

      redisStore.set('otp_limit:ratelimit@example.com', 5);

      const sixthRes = await request(app).post('/api/v1/auth/register').send({
        email: 'ratelimit@example.com',
        phone: '0909000006',
        fullName: 'Rate Limit User',
        password: 'Password@123',
      });

      expect(sixthRes.status).toBe(429);
      expect(sixthRes.body.success).toBe(false);
      expect(sixthRes.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    });

    it('verifies OTP using +84 Vietnamese phone identifier and activates account', async () => {
      await request(app).post('/api/v1/auth/register').send({
        email: 'phone.otp@example.com',
        phone: '+84909444555',
        fullName: 'Phone OTP User',
        password: 'Password@123',
      });

      const sentOtp = (mailService.sendOtpEmail as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string;

      const verifyRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: '+84909444555',
        otpCode: sentOtp,
      });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.data.user.status).toBe(UserStatus.ACTIVE);
      expect(verifyRes.body.data.user.phone).toBe('0909444555');
    });

    it('rejects verify-otp for DISABLED (401) and LOCKED (423) accounts', async () => {
      const disabledUser = await seedUser({
        email: 'disabled.otp@example.com',
        phone: '0909111001',
        status: UserStatus.DISABLED,
      });
      const lockedUser = await seedUser({
        email: 'locked.otp@example.com',
        phone: '0909111002',
        status: UserStatus.LOCKED,
        lockedUntil: new Date(Date.now() + 60_000),
      });

      tokens.push(
        {
          id: nextTokenId++,
          userId: disabledUser.id,
          tokenType: AuthTokenType.OTP_VERIFY,
          tokenHash: jwtService.hashToken('123456'),
          expiresAt: new Date(Date.now() + 180_000),
          usedAt: null,
          revokedAt: null,
        },
        {
          id: nextTokenId++,
          userId: lockedUser.id,
          tokenType: AuthTokenType.OTP_VERIFY,
          tokenHash: jwtService.hashToken('654321'),
          expiresAt: new Date(Date.now() + 180_000),
          usedAt: null,
          revokedAt: null,
        },
      );

      const disabledRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: 'disabled.otp@example.com',
        otpCode: '123456',
      });
      expect(disabledRes.status).toBe(401);
      expect(disabledRes.body.error.code).toBe('UNAUTHORIZED');

      const lockedRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: 'locked.otp@example.com',
        otpCode: '654321',
      });
      expect(lockedRes.status).toBe(423);
      expect(lockedRes.body.error.code).toBe('ACCOUNT_LOCKED');
    });

    it('does not leak PENDING_VERIFY status on wrong password in login', async () => {
      await seedUser({
        email: 'enum.pending@example.com',
        phone: '0909222333',
        status: UserStatus.PENDING_VERIFY,
      });

      const wrongPassRes = await request(app).post('/api/v1/auth/login').send({
        identifier: 'enum.pending@example.com',
        password: 'WrongPassword@1',
      });

      expect(wrongPassRes.status).toBe(401);
      expect(wrongPassRes.body.error.code).toBe('UNAUTHORIZED');
      expect(wrongPassRes.body.error.details).toBeUndefined();
    });

    it('enforces verify-otp rate limit across email + phone and under parallel brute-force requests', async () => {
      await request(app).post('/api/v1/auth/register').send({
        email: 'verify.limit@example.com',
        phone: '0909333444',
        fullName: 'Verify Limit',
        password: 'Password@123',
      });

      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          request(app)
            .post('/api/v1/auth/verify-otp')
            .send({
              identifier: idx % 2 === 0 ? 'verify.limit@example.com' : '0909333444',
              otpCode: '000000',
            }),
        ),
      );

      const statuses = responses.map((r) => r.status);
      expect(statuses.filter((s) => s === 400)).toHaveLength(5);
      expect(statuses.filter((s) => s === 429)).toHaveLength(3);
    });

    it('fails closed with 500 INTERNAL_SERVER_ERROR when the Redis verify-otp limiter is unavailable', async () => {
      await seedUser({ email: 'verify.redis.down@example.com', phone: '0909333445' });
      vi.spyOn(redis, 'incr').mockRejectedValueOnce(new Error('redis unavailable'));

      const res = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: 'verify.redis.down@example.com',
        otpCode: '000000',
      });

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('redis unavailable');
    });
  });

  describe('POST /api/v1/auth/logout (BE-04-2)', () => {
    async function login(
      identifier = 'an.nguyen@email.com',
      password = 'Password@123',
    ): Promise<{ accessToken: string; refreshToken: string }> {
      const res = await request(app).post('/api/v1/auth/login').send({ identifier, password });
      expect(res.status).toBe(200);
      return {
        accessToken: res.body.data.accessToken as string,
        refreshToken: res.body.data.refreshToken as string,
      };
    }

    function blacklistKey(accessToken: string): string {
      return `jwt_blacklist:${jwtService.hashToken(accessToken)}`;
    }

    function expectAccessTokenBlacklisted(accessToken: string): void {
      const key = blacklistKey(accessToken);
      expect(redisStore.get(key)).toBeDefined();
      const ttl = redisTtlStore.get(key);
      expect(ttl).toBeDefined();
      expect(ttl!).toBeGreaterThan(0);
      expect(ttl!).toBeLessThanOrEqual(env.JWT_ACCESS_EXPIRES_IN);
    }

    it('logs out one session, revokes only its refresh token, blacklists its access token, and rejects reuse', async () => {
      const user = await seedUser();
      const sessionA = await login();
      const sessionB = await login('0909888684');

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .send({ refreshToken: sessionA.refreshToken });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.message).toBe('Đăng xuất thành công.');

      const tokenA = tokens.find(
        (token) =>
          token.userId === user.id &&
          token.tokenType === AuthTokenType.REFRESH &&
          token.tokenHash === jwtService.hashToken(sessionA.refreshToken),
      );
      const tokenB = tokens.find(
        (token) =>
          token.userId === user.id &&
          token.tokenType === AuthTokenType.REFRESH &&
          token.tokenHash === jwtService.hashToken(sessionB.refreshToken),
      );
      expect(tokenA?.revokedAt).toBeInstanceOf(Date);
      expect(tokenB?.revokedAt).toBeNull();
      expectAccessTokenBlacklisted(sessionA.accessToken);
      expect(redisStore.has(blacklistKey(sessionB.accessToken))).toBe(false);

      const loggedOutAccess = await request(app)
        .get('/api/v1/member/profile')
        .set('Authorization', `Bearer ${sessionA.accessToken}`);
      expect(loggedOutAccess.status).toBe(401);
      expect(loggedOutAccess.body.success).toBe(false);
      expect(loggedOutAccess.body.error.code).toBe('UNAUTHORIZED');

      const otherSession = await request(app)
        .get('/api/v1/member/profile')
        .set('Authorization', `Bearer ${sessionB.accessToken}`);
      expect(otherSession.status).toBe(200);
      expect(otherSession.body.success).toBe(true);
      expect(otherSession.body.data.email).toBe(user.email);

      const otherRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: sessionB.refreshToken });
      expect(otherRefresh.status).toBe(200);

      const revokedRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: sessionA.refreshToken });
      expect(revokedRefresh.status).toBe(401);
      expect(revokedRefresh.body.error.code).toBe('UNAUTHORIZED');
    });

    it('revokes every active refresh token for the user when allDevices is true', async () => {
      const user = await seedUser();
      const otherUser = await seedUser({
        email: 'other.user@email.com',
        phone: '0909777666',
      });
      const sessionA = await login();
      const sessionB = await login('0909888684');
      const otherSession = await login('other.user@email.com');

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .send({ allDevices: true });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const userRefreshTokens = tokens.filter(
        (token) => token.userId === user.id && token.tokenType === AuthTokenType.REFRESH,
      );
      expect(userRefreshTokens).toHaveLength(2);
      expect(userRefreshTokens.every((token) => token.revokedAt instanceof Date)).toBe(true);

      const otherRefreshToken = tokens.find(
        (token) =>
          token.userId === otherUser.id &&
          token.tokenType === AuthTokenType.REFRESH &&
          token.tokenHash === jwtService.hashToken(otherSession.refreshToken),
      );
      expect(otherRefreshToken?.revokedAt).toBeNull();
      expectAccessTokenBlacklisted(sessionA.accessToken);

      for (const session of [sessionA, sessionB]) {
        const refreshRes = await request(app)
          .post('/api/v1/auth/refresh')
          .send({ refreshToken: session.refreshToken });
        expect(refreshRes.status).toBe(401);
        expect(refreshRes.body.error.code).toBe('UNAUTHORIZED');
      }

      const otherRefreshRes = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: otherSession.refreshToken });
      expect(otherRefreshRes.status).toBe(200);
    });

    it('accepts an omitted body, blacklists the access token, and localizes the success message', async () => {
      await seedUser();
      const session = await login();

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .set('Accept-Language', 'en');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.message).toBe('Logged out successfully.');
      expectAccessTokenBlacklisted(session.accessToken);

      const stillActiveRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: session.refreshToken });
      expect(stillActiveRefresh.status).toBe(200);
    });

    it('is idempotent when the supplied refresh token was already revoked', async () => {
      await seedUser();
      const firstSession = await login();
      const secondSession = await login('0909888684');

      const firstLogout = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${firstSession.accessToken}`)
        .send({ refreshToken: firstSession.refreshToken });
      expect(firstLogout.status).toBe(200);

      const freshSession = await login();
      const repeatedLogout = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${freshSession.accessToken}`)
        .send({ refreshToken: firstSession.refreshToken });

      expect(repeatedLogout.status).toBe(200);
      expect(repeatedLogout.body.success).toBe(true);
      expectAccessTokenBlacklisted(freshSession.accessToken);

      const unrelatedSession = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: secondSession.refreshToken });
      expect(unrelatedSession.status).toBe(200);
    });

    it('never revokes a refresh token owned by another user', async () => {
      await seedUser();
      await seedUser({ email: 'other.user@email.com', phone: '0909777666' });
      const sessionA = await login();
      const sessionB = await login('other.user@email.com');

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .send({ refreshToken: sessionB.refreshToken });

      expect(res.status).toBe(200);
      expectAccessTokenBlacklisted(sessionA.accessToken);

      const otherRefreshRes = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: sessionB.refreshToken });
      expect(otherRefreshRes.status).toBe(200);
    });

    it('requires a valid, non-expired access token', async () => {
      await seedUser();
      const session = await login();

      const noToken = await request(app).post('/api/v1/auth/logout');
      expect(noToken.status).toBe(401);
      expect(noToken.body.error.code).toBe('UNAUTHORIZED');

      const invalidToken = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', 'Bearer not-a-jwt');
      expect(invalidToken.status).toBe(401);
      expect(invalidToken.body.error.code).toBe('UNAUTHORIZED');

      const expiredToken = jwt.sign(
        { sub: 1, email: 'an.nguyen@email.com', role: UserRole.MEMBER, type: 'access' },
        env.JWT_ACCESS_SECRET,
        { algorithm: 'HS256', expiresIn: -10 },
      );
      const expired = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(expired.status).toBe(401);
      expect(expired.body.error.code).toBe('TOKEN_EXPIRED');

      const missingExpToken = jwt.sign(
        {
          sub: 1,
          email: 'an.nguyen@email.com',
          role: UserRole.MEMBER,
          type: 'access',
          jti: 'missing-exp',
        },
        env.JWT_ACCESS_SECRET,
        { algorithm: 'HS256' },
      );
      const missingExp = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${missingExpToken}`);
      expect(missingExp.status).toBe(401);
      expect(missingExp.body.error.code).toBe('UNAUTHORIZED');

      expect(redisStore.has(blacklistKey(session.accessToken))).toBe(false);
    });

    it('rejects malformed logout payloads with 400 VALIDATION_FAILED', async () => {
      await seedUser();
      const session = await login();

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .send({ allDevices: 'yes', refreshToken: 42 });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(redisStore.has(blacklistKey(session.accessToken))).toBe(false);
    });

    it('fails closed with 500 INTERNAL_SERVER_ERROR when the Redis blacklist lookup fails', async () => {
      await seedUser();
      const session = await login();
      vi.spyOn(redis, 'get').mockRejectedValueOnce(new Error('redis unavailable'));

      const res = await request(app)
        .get('/api/v1/member/profile')
        .set('Authorization', `Bearer ${session.accessToken}`);

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('redis unavailable');
    });
  });

  describe('POST /api/v1/auth/resend-otp (BE-05)', () => {
    const sendOtpMock = () => mailService.sendOtpEmail as ReturnType<typeof vi.fn>;
    const email = 'resend.user@example.com';

    it('resends a fresh OTP to a pending user, revokes the previous OTP, logs dev OTP, and activates the account with the new code', async () => {
      const loggerSpy = vi.spyOn(logger, 'info');
      const registerRes = await request(app).post('/api/v1/auth/register').send({
        email,
        phone: '0909555001',
        fullName: 'Resend User',
        password: 'Password@123',
      });
      expect(registerRes.status).toBe(201);

      const res = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: `  ${email.toUpperCase()}  ` });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({
        identifier: email,
        maskedDestination: 're***@example.com',
        channel: 'EMAIL',
        otpExpiresInSeconds: 180,
        resendAvailableInSeconds: 60,
        maxAttemptsPerHour: 5,
        attemptsRemainingInHour: 3,
      });
      const otpExpiresAt = new Date(res.body.data.otpExpiresAt as string).getTime();
      expect(otpExpiresAt).toBeGreaterThan(Date.now() + 170_000);
      expect(otpExpiresAt).toBeLessThanOrEqual(Date.now() + 181_000);

      expect(sendOtpMock()).toHaveBeenCalledTimes(2);
      const resentOtp = sendOtpMock().mock.calls[1]![1] as string;
      expect(resentOtp).toMatch(/^\d{6}$/);
      expect(loggerSpy).toHaveBeenCalledWith(
        { email },
        `[DEV OTP] Verification code for ${email}: ${resentOtp}`,
      );

      const otpTokens = tokens.filter((token) => token.tokenType === AuthTokenType.OTP_VERIFY);
      expect(otpTokens).toHaveLength(2);
      expect(otpTokens[0]!.revokedAt).toBeInstanceOf(Date);
      expect(otpTokens[1]!.revokedAt).toBeNull();
      expect(otpTokens[1]!.usedAt).toBeNull();
      expect(otpTokens[1]!.tokenHash).toBe(jwtService.hashToken(resentOtp));

      const verifyRes = await request(app).post('/api/v1/auth/verify-otp').send({
        identifier: email,
        otpCode: resentOtp,
      });
      expect(verifyRes.status).toBe(200);
      expect(users[0]!.status).toBe(UserStatus.ACTIVE);
    });

    it('accepts a normalized Vietnamese phone identifier and shares the account email OTP quota', async () => {
      await seedUser({
        email: 'phone.resend@example.com',
        phone: '0909555002',
        status: UserStatus.PENDING_VERIFY,
      });

      const res = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: '+84909555002' });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        identifier: 'phone.resend@example.com',
        maskedDestination: 'ph***@example.com',
        channel: 'EMAIL',
        attemptsRemainingInHour: 4,
      });
      expect(sendOtpMock()).toHaveBeenCalledWith(
        'phone.resend@example.com',
        expect.stringMatching(/^\d{6}$/),
        3,
      );
      expect(redisStore.get('otp_limit:phone.resend@example.com')).toBe(1);
    });

    it('shares the hourly OTP send quota with register and returns 429 RATE_LIMIT_EXCEEDED on the 6th send', async () => {
      const quotaEmail = 'quota.resend@example.com';
      const registerRes = await request(app).post('/api/v1/auth/register').send({
        email: quotaEmail,
        phone: '0909555003',
        fullName: 'Quota User',
        password: 'Password@123',
      });
      expect(registerRes.status).toBe(201);

      for (let i = 0; i < 4; i += 1) {
        const res = await request(app)
          .post('/api/v1/auth/resend-otp')
          .send({ identifier: quotaEmail });
        expect(res.status).toBe(200);
        expect(res.body.data.attemptsRemainingInHour).toBe(3 - i);
      }

      const sixthSend = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: quotaEmail });

      expect(sixthSend.status).toBe(429);
      expect(sixthSend.body.success).toBe(false);
      expect(sixthSend.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(sendOtpMock()).toHaveBeenCalledTimes(5);
      expect(redisStore.get(`otp_limit:${quotaEmail}`)).toBe(6);

      const otpTokens = tokens.filter((token) => token.tokenType === AuthTokenType.OTP_VERIFY);
      expect(otpTokens).toHaveLength(5);
      expect(otpTokens[4]!.revokedAt).toBeNull();
    });

    it('rejects unknown, active, and disabled accounts with 400 without consuming send quota or sending mail', async () => {
      await seedUser({
        email: 'active.resend@example.com',
        phone: '0909555004',
        status: UserStatus.ACTIVE,
      });
      await seedUser({
        email: 'disabled.resend@example.com',
        phone: '0909555005',
        status: UserStatus.DISABLED,
      });

      for (const identifier of [
        'unknown.resend@example.com',
        'active.resend@example.com',
        'disabled.resend@example.com',
      ]) {
        const res = await request(app)
          .post('/api/v1/auth/resend-otp')
          .send({ identifier });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(res.body.error.details?.[0]?.field).toBe('identifier');
      }

      expect(sendOtpMock()).not.toHaveBeenCalled();
      expect(tokens).toHaveLength(0);
      expect(redisStore.has('otp_limit:unknown.resend@example.com')).toBe(false);
      expect(redisStore.has('otp_limit:active.resend@example.com')).toBe(false);
      expect(redisStore.has('otp_limit:disabled.resend@example.com')).toBe(false);
      expect(redisStore.get('otp_resend_probe_limit:unknown.resend@example.com')).toBe(1);
      expect(redisStore.get('otp_resend_probe_limit:active.resend@example.com')).toBe(1);
      expect(redisStore.get('otp_resend_probe_limit:disabled.resend@example.com')).toBe(1);
    });

    it('rejects malformed resend payloads with 400 VALIDATION_FAILED', async () => {
      const res = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: '   ' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(sendOtpMock()).not.toHaveBeenCalled();
      expect(tokens).toHaveLength(0);
    });

    it('fails closed with 500 INTERNAL_SERVER_ERROR when the Redis quota store is unavailable', async () => {
      await seedUser({
        email: 'redis.down@example.com',
        phone: '0909555006',
        status: UserStatus.PENDING_VERIFY,
      });
      vi.spyOn(redis, 'incr').mockRejectedValueOnce(new Error('redis unavailable'));

      const res = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: 'redis.down@example.com' });

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).not.toContain('redis unavailable');
      expect(sendOtpMock()).not.toHaveBeenCalled();
      expect(tokens).toHaveLength(0);
    });

    it('repairs a missing quota TTL by issuing EXPIRE NX on every send', async () => {
      const quotaEmail = 'ttl.resend@example.com';
      await seedUser({
        email: quotaEmail,
        phone: '0909555007',
        status: UserStatus.PENDING_VERIFY,
      });
      redisStore.set(`otp_limit:${quotaEmail}`, 2);
      const expireSpy = redis.expire as unknown as ReturnType<typeof vi.fn>;

      const res = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: quotaEmail });

      expect(res.status).toBe(200);
      expect(expireSpy).toHaveBeenCalledWith(`otp_limit:${quotaEmail}`, 3600, 'NX');
    });

    it('rate limits repeated non-pending resend probes to 429 RATE_LIMIT_EXCEEDED', async () => {
      for (let i = 0; i < 5; i += 1) {
        const res = await request(app)
          .post('/api/v1/auth/resend-otp')
          .send({ identifier: 'probe.resend@example.com' });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }

      const sixth = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: 'probe.resend@example.com' });

      expect(sixth.status).toBe(429);
      expect(sixth.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(sendOtpMock()).not.toHaveBeenCalled();
    });

    it('skips sending OTP email when the token was superseded before delivery', async () => {
      const email = 'stale.otp@example.com';
      await seedUser({
        email,
        phone: '0909555008',
        status: UserStatus.PENDING_VERIFY,
      });
      vi.spyOn(authTokenRepository, 'findActiveToken').mockResolvedValueOnce(null);

      const res = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: email });

      expect(res.status).toBe(200);
      expect(sendOtpMock()).not.toHaveBeenCalled();
    });

    it('logs a delivery-failure signal when the OTP email transport returns false', async () => {
      const email = 'otp.delivery.fail@example.com';
      await seedUser({
        email,
        phone: '0909555009',
        status: UserStatus.PENDING_VERIFY,
      });
      vi.spyOn(mailService, 'sendOtpEmail').mockResolvedValueOnce(false);
      const errorSpy = vi.spyOn(logger, 'error');

      const res = await request(app)
        .post('/api/v1/auth/resend-otp')
        .send({ identifier: email });

      expect(res.status).toBe(200);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({ email, emailType: 'OTP_VERIFY' }),
        'OTP email delivery failed',
      );
    });
  });

  describe('Password reset endpoints (BE-05)', () => {
    const sendResetMock = () => mailService.sendPasswordResetEmail as ReturnType<typeof vi.fn>;

    async function issueResetToken(targetEmail: string): Promise<string> {
      const res = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: targetEmail });
      expect(res.status).toBe(200);
      const calls = sendResetMock().mock.calls;
      const latest = calls[calls.length - 1] as [string, string, number] | undefined;
      expect(latest).toBeDefined();
      return latest![1];
    }

    function resetTokensOf(userId: number): MockTokenRecord[] {
      return tokens.filter(
        (token) => token.userId === userId && token.tokenType === AuthTokenType.RESET_PASSWORD,
      );
    }

    describe('POST /api/v1/auth/forgot-password', () => {
      it('stores a SHA-256 reset token for 15 minutes, sends the reset email, logs dev token, and returns masked data', async () => {
        const targetEmail = 'reset.user@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909556001' });
        const loggerSpy = vi.spyOn(logger, 'info');

        const res = await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email: '  RESET.User@Example.com  ' });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual({
          maskedEmail: 're***@example.com',
          expiresInSeconds: 900,
          message: 'Đã gửi liên kết đặt lại mật khẩu (hiệu lực 15 phút).',
        });

        expect(sendResetMock()).toHaveBeenCalledTimes(1);
        const [to, rawToken, expiresMinutes] = sendResetMock().mock.calls[0] as [
          string,
          string,
          number,
        ];
        expect(to).toBe(targetEmail);
        expect(rawToken).toMatch(/^[a-f0-9]{64}$/);
        expect(expiresMinutes).toBe(15);

        const resetTokens = resetTokensOf(user.id);
        expect(resetTokens).toHaveLength(1);
        const stored = resetTokens[0]!;
        expect(stored.tokenHash).toBe(jwtService.hashToken(rawToken));
        expect(stored.tokenHash).not.toBe(rawToken);
        expect(stored.usedAt).toBeNull();
        expect(stored.revokedAt).toBeNull();
        expect(stored.expiresAt.getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);
        expect(stored.expiresAt.getTime()).toBeLessThanOrEqual(
          Date.now() + 15 * 60 * 1000 + 1000,
        );

        expect(loggerSpy).toHaveBeenCalledWith(
          { email: targetEmail },
          expect.stringContaining('[DEV RESET PASSWORD]'),
        );
        const loggedMessage = loggerSpy.mock.calls.find((call) =>
          String(call[1]).includes('[DEV RESET PASSWORD]'),
        )?.[1];
        expect(String(loggedMessage)).toContain(rawToken);
      });

      it('returns the same generic 200 for an unknown email without sending mail or storing a token', async () => {
        const res = await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email: 'nobody@example.com' });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual({
          maskedEmail: 'no***@example.com',
          expiresInSeconds: 900,
          message: 'Đã gửi liên kết đặt lại mật khẩu (hiệu lực 15 phút).',
        });
        expect(sendResetMock()).not.toHaveBeenCalled();
        expect(tokens).toHaveLength(0);
        expect(redisStore.get('forgot_password_limit:nobody@example.com')).toBe(1);
      });

      it('rejects a malformed email with 400 VALIDATION_FAILED', async () => {
        const res = await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email: 'not-an-email' });

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(sendResetMock()).not.toHaveBeenCalled();
        expect(tokens).toHaveLength(0);
      });

      it('localizes the forgot-password success message in English', async () => {
        await seedUser({ email: 'english.reset@example.com', phone: '0909556002' });

        const res = await request(app)
          .post('/api/v1/auth/forgot-password')
          .set('Accept-Language', 'en')
          .send({ email: 'english.reset@example.com' });

        expect(res.status).toBe(200);
        expect(res.body.data.message).toBe('Password reset link sent (valid for 15 minutes).');
      });

      it('revokes previously issued reset tokens whenever a new reset email is requested', async () => {
        const targetEmail = 'revoke.reset@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909556003' });

        const firstToken = await issueResetToken(targetEmail);
        const secondToken = await issueResetToken(targetEmail);

        const resetTokens = resetTokensOf(user.id);
        expect(resetTokens).toHaveLength(2);
        expect(resetTokens[0]!.revokedAt).toBeInstanceOf(Date);
        expect(resetTokens[1]!.revokedAt).toBeNull();
        expect(resetTokens[0]!.tokenHash).toBe(jwtService.hashToken(firstToken));
        expect(resetTokens[1]!.tokenHash).toBe(jwtService.hashToken(secondToken));

        const oldTokenRes = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: firstToken, newPassword: 'NewPassword@456' });
        expect(oldTokenRes.status).toBe(400);
        expect(oldTokenRes.body.error.code).toBe('VALIDATION_FAILED');
      });

      it('rate limits reset password requests to 5 per hour and returns 429 RATE_LIMIT_EXCEEDED on the 6th', async () => {
        const targetEmail = 'limit.reset@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909556004' });

        for (let i = 0; i < 5; i += 1) {
          const res = await request(app)
            .post('/api/v1/auth/forgot-password')
            .send({ email: targetEmail });
          expect(res.status).toBe(200);
        }

        const sixth = await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email: targetEmail });

        expect(sixth.status).toBe(429);
        expect(sixth.body.success).toBe(false);
        expect(sixth.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
        expect(sendResetMock()).toHaveBeenCalledTimes(5);
        expect(resetTokensOf(user.id)).toHaveLength(5);
        expect(redisStore.get(`forgot_password_limit:${targetEmail}`)).toBe(6);
      });

      it('fails closed with 500 INTERNAL_SERVER_ERROR when the Redis quota store is unavailable', async () => {
        await seedUser({ email: 'reset.redis.down@example.com', phone: '0909556005' });
        vi.spyOn(redis, 'incr').mockRejectedValueOnce(new Error('redis unavailable'));

        const res = await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email: 'reset.redis.down@example.com' });

        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
        expect(res.body.error.message).not.toContain('redis unavailable');
        expect(sendResetMock()).not.toHaveBeenCalled();
        expect(tokens).toHaveLength(0);
      });

      it('rate limits forgot-password requests per client IP across distinct emails', async () => {
        for (let i = 0; i < 20; i += 1) {
          const res = await request(app)
            .post('/api/v1/auth/forgot-password')
            .send({ email: `forgot.ip.${i}@example.com` });
          expect(res.status).toBe(200);
        }

        const rateLimited = await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email: 'forgot.ip.limited@example.com' });

        expect(rateLimited.status).toBe(429);
        expect(rateLimited.body.success).toBe(false);
        expect(rateLimited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
        expect(sendResetMock()).not.toHaveBeenCalled();
      });

      it('skips sending reset email when the token was superseded before delivery', async () => {
        const email = 'stale.reset@example.com';
        await seedUser({ email, phone: '0909556006' });
        vi.spyOn(authTokenRepository, 'findActiveToken').mockResolvedValueOnce(null);

        const res = await request(app)
          .post('/api/v1/auth/forgot-password')
          .send({ email });

        expect(res.status).toBe(200);
        expect(sendResetMock()).not.toHaveBeenCalled();
      });
    });

    describe('POST /api/v1/auth/reset-password', () => {
      it('resets the password with a valid one-time token, invalidates it immediately, and rejects the second use', async () => {
        const targetEmail = 'reset.ok@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909557001' });
        const rawToken = await issueResetToken(targetEmail);

        const res = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: ` ${rawToken} `, newPassword: 'NewPassword@456' });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual({ message: 'Đặt lại mật khẩu thành công.' });
        expect(await bcrypt.compare('NewPassword@456', user.passwordHash)).toBe(true);
        expect(await bcrypt.compare('Password@123', user.passwordHash)).toBe(false);

        const stored = resetTokensOf(user.id)[0]!;
        expect(stored.usedAt).toBeInstanceOf(Date);
        expect(stored.revokedAt).toBeInstanceOf(Date);

        const reuse = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'AnotherPassword@789' });
        expect(reuse.status).toBe(400);
        expect(reuse.body.success).toBe(false);
        expect(reuse.body.error.code).toBe('VALIDATION_FAILED');
        expect(await bcrypt.compare('NewPassword@456', user.passwordHash)).toBe(true);

        const oldPasswordLogin = await request(app).post('/api/v1/auth/login').send({
          identifier: targetEmail,
          password: 'Password@123',
        });
        expect(oldPasswordLogin.status).toBe(401);

        const newPasswordLogin = await request(app).post('/api/v1/auth/login').send({
          identifier: targetEmail,
          password: 'NewPassword@456',
        });
        expect(newPasswordLogin.status).toBe(200);
        expect(newPasswordLogin.body.data.accessToken).toBeTruthy();
      });

      it('rejects an expired reset token with 400 TOKEN_EXPIRED without changing the password', async () => {
        const targetEmail = 'expired.reset@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909557002' });
        const rawToken = await issueResetToken(targetEmail);
        const stored = resetTokensOf(user.id)[0]!;
        const originalHash = user.passwordHash;
        stored.expiresAt = new Date(Date.now() - 1000);

        const res = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('TOKEN_EXPIRED');
        expect(user.passwordHash).toBe(originalHash);
        expect(stored.usedAt).toBeNull();
      });

      it('rejects an unknown token with 400 VALIDATION_FAILED without changing the password', async () => {
        const user = await seedUser({
          email: 'invalid.reset@example.com',
          phone: '0909557003',
        });
        const originalHash = user.passwordHash;

        const res = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: 'not-a-real-reset-token', newPassword: 'NewPassword@456' });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(res.body.error.details?.[0]?.field).toBe('token');
        expect(user.passwordHash).toBe(originalHash);
      });

      it('rejects OTP_VERIFY tokens for password reset', async () => {
        const user = await seedUser({
          email: 'wrong-type.reset@example.com',
          phone: '0909557004',
        });
        const rawToken = 'otp-token-must-not-reset-password';
        tokens.push({
          id: nextTokenId++,
          userId: user.id,
          tokenType: AuthTokenType.OTP_VERIFY,
          tokenHash: jwtService.hashToken(rawToken),
          expiresAt: new Date(Date.now() + 180_000),
          usedAt: null,
          revokedAt: null,
        });
        const originalHash = user.passwordHash;

        const res = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(user.passwordHash).toBe(originalHash);
        expect(tokens[0]!.usedAt).toBeNull();
      });

      it('rejects a weak newPassword with 400 VALIDATION_FAILED and leaves the token usable', async () => {
        const targetEmail = 'weak.reset@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909557005' });
        const rawToken = await issueResetToken(targetEmail);
        const originalHash = user.passwordHash;
        const stored = resetTokensOf(user.id)[0]!;

        const weakRes = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'weakpass' });

        expect(weakRes.status).toBe(400);
        expect(weakRes.body.error.code).toBe('VALIDATION_FAILED');
        expect(user.passwordHash).toBe(originalHash);
        expect(stored.usedAt).toBeNull();
        expect(stored.revokedAt).toBeNull();

        const retryRes = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });
        expect(retryRes.status).toBe(200);
        expect(await bcrypt.compare('NewPassword@456', user.passwordHash)).toBe(true);
      });

      it('does not change the password when the atomic token consumption loses a race', async () => {
        const targetEmail = 'race.reset@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909557006' });
        const rawToken = await issueResetToken(targetEmail);
        const originalHash = user.passwordHash;
        vi.spyOn(authTokenRepository, 'updateWhere').mockResolvedValueOnce(0);

        const res = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(user.passwordHash).toBe(originalHash);
      });

      it('revokes all active refresh-token sessions after a successful password reset', async () => {
        const targetEmail = 'sessions.reset@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909557008' });
        const firstLogin = await request(app).post('/api/v1/auth/login').send({
          identifier: targetEmail,
          password: 'Password@123',
        });
        const secondLogin = await request(app).post('/api/v1/auth/login').send({
          identifier: targetEmail,
          password: 'Password@123',
        });
        expect(firstLogin.status).toBe(200);
        expect(secondLogin.status).toBe(200);

        const rawToken = await issueResetToken(targetEmail);
        const resetRes = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });
        expect(resetRes.status).toBe(200);

        const refreshTokens = tokens.filter(
          (token) => token.userId === user.id && token.tokenType === AuthTokenType.REFRESH,
        );
        expect(refreshTokens).toHaveLength(2);
        expect(refreshTokens.every((token) => token.revokedAt instanceof Date)).toBe(true);

        const oldSessionRefresh = await request(app)
          .post('/api/v1/auth/refresh')
          .send({ refreshToken: firstLogin.body.data.refreshToken });
        expect(oldSessionRefresh.status).toBe(401);
        expect(oldSessionRefresh.body.error.code).toBe('UNAUTHORIZED');

        const newSession = await request(app).post('/api/v1/auth/login').send({
          identifier: targetEmail,
          password: 'NewPassword@456',
        });
        expect(newSession.status).toBe(200);
        const newRefresh = await request(app)
          .post('/api/v1/auth/refresh')
          .send({ refreshToken: newSession.body.data.refreshToken });
        expect(newRefresh.status).toBe(200);
      });

      it('localizes the reset-password success message in English', async () => {
        const targetEmail = 'english.ok.reset@example.com';
        await seedUser({ email: targetEmail, phone: '0909557007' });
        const rawToken = await issueResetToken(targetEmail);

        const res = await request(app)
          .post('/api/v1/auth/reset-password')
          .set('Accept-Language', 'en')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });

        expect(res.status).toBe(200);
        expect(res.body.data.message).toBe('Password reset successfully.');
      });

      it('unlocks a temporarily locked account after a successful password reset', async () => {
        const targetEmail = 'locked.reset@example.com';
        const user = await seedUser({
          email: targetEmail,
          phone: '0909557009',
          status: UserStatus.LOCKED,
          failedAttempts: 5,
          lockedUntil: new Date(Date.now() + 10 * 60 * 1000),
        });
        const rawToken = await issueResetToken(targetEmail);

        const resetRes = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });

        expect(resetRes.status).toBe(200);
        expect(user.status).toBe(UserStatus.ACTIVE);
        expect(user.failedAttempts).toBe(0);
        expect(user.lockedUntil).toBeNull();

        const loginRes = await request(app).post('/api/v1/auth/login').send({
          identifier: targetEmail,
          password: 'NewPassword@456',
        });
        expect(loginRes.status).toBe(200);
      });

      it('appends a PASSWORD_RESET audit log entry without storing password hashes', async () => {
        const targetEmail = 'audit.reset@example.com';
        const user = await seedUser({ email: targetEmail, phone: '0909557010' });
        const originalHash = user.passwordHash;
        const rawToken = await issueResetToken(targetEmail);

        const resetRes = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: rawToken, newPassword: 'NewPassword@456' });
        expect(resetRes.status).toBe(200);

        const appendMock = auditLogRepository.append as unknown as ReturnType<typeof vi.fn>;
        expect(appendMock).toHaveBeenCalledTimes(1);
        const [auditData, auditOptions] = appendMock.mock.calls[0] as [
          Record<string, unknown>,
          { transaction?: unknown },
        ];
        expect(auditData).toMatchObject({
          userId: user.id,
          action: 'PASSWORD_RESET',
          entityName: 'users',
          entityId: user.id,
          oldValues: null,
        });
        expect(auditData.newValues).toMatchObject({
          passwordChanged: true,
          sessionsRevoked: true,
        });
        expect(typeof auditData.ipAddress).toBe('string');
        expect(auditOptions.transaction).toBeDefined();

        const serialized = JSON.stringify(auditData);
        expect(serialized).not.toContain(originalHash);
        expect(serialized).not.toContain(user.passwordHash);
      });

      it('rate limits reset-password requests per client IP across attempts', async () => {
        for (let i = 0; i < 30; i += 1) {
          const res = await request(app)
            .post('/api/v1/auth/reset-password')
            .send({ token: `invalid-token-${i}`, newPassword: 'NewPassword@456' });
          expect(res.status).toBe(400);
        }

        const rateLimited = await request(app)
          .post('/api/v1/auth/reset-password')
          .send({ token: 'invalid-token-limited', newPassword: 'NewPassword@456' });

        expect(rateLimited.status).toBe(429);
        expect(rateLimited.body.success).toBe(false);
        expect(rateLimited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
      });
    });
  });
});
