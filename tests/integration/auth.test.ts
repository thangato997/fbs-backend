import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  AuthTokenType,
  authTokenRepository,
  sequelize,
  type User,
  UserRole,
  UserStatus,
  userRepository,
} from '../../src/database/index.js';
import { jwtService } from '../../src/modules/auth/jwt.service.js';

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
  let nextUserId = 1;
  let nextTokenId = 1;

  beforeEach(() => {
    vi.restoreAllMocks();
    users = [];
    tokens = [];
    nextUserId = 1;
    nextTokenId = 1;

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
      ...overrides,
    };
    users.push(record);
    return record;
  }

  describe('POST /api/v1/auth/register', () => {
    it('registers a new member, hashes password with bcrypt, stores OTP hash, and returns 201', async () => {
      const res = await request(app).post('/api/v1/auth/register').send({
        email: 'NewUser@Example.com',
        phone: '0909888684',
        fullName: 'Nguyễn Văn An',
        password: 'Password@123',
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({
        identifier: '0909888684',
        maskedDestination: '0909***684',
        channel: 'SMS',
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

      const csUsers = await request(app)
        .get('/api/v1/admin/users')
        .set('Authorization', `Bearer ${csToken}`);
      expect(csUsers.status).toBe(403);
      expect(csUsers.body.error.code).toBe('FORBIDDEN');

      // OPS_ADMIN can mutate flights (passes RBAC -> 404), but cannot access /admin/users (403)
      const opsCreateFlight = await request(app)
        .post('/api/v1/admin/flights')
        .set('Authorization', `Bearer ${opsToken}`);
      expect(opsCreateFlight.status).toBe(404);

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
  });
});
