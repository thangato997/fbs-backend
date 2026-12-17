import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { redis } from '../../config/redis.js';
import {
  AuthTokenType,
  authTokenRepository,
  sequelize,
  toSafeId,
  type User,
  UserRole,
  UserStatus,
  userRepository,
} from '../../database/index.js';
import { AppError } from '../common/apiResponse.js';
import { mailService } from '../common/mail.service.js';
import {
  type LoginInput,
  type LogoutInput,
  normalizeVietnamesePhone,
  type RefreshInput,
  type RegisterInput,
  type VerifyOtpInput,
} from './auth.schema.js';
import { jwtService } from './jwt.service.js';
import { tokenBlacklistService } from './token-blacklist.service.js';

const LOCKOUT_MAX_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const OTP_TTL_SECONDS = 180;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_ATTEMPTS_PER_HOUR = 5;
const OTP_RATE_LIMIT_WINDOW_SECONDS = 3600;
const OTP_VERIFY_MAX_ATTEMPTS = 5;
const OTP_VERIFY_WINDOW_SECONDS = 900;
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('DummyPassword@123!', env.BCRYPT_ROUNDS);

export interface UserSummaryDto {
  id: number;
  email: string;
  phone: string | null;
  fullName: string;
  role: UserRole;
  status: UserStatus;
  loyaltyPoints: number;
}

export interface AuthTokenData {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: UserSummaryDto;
}

export interface OtpChallengeData {
  identifier: string;
  maskedDestination: string;
  channel: 'SMS' | 'EMAIL';
  otpExpiresInSeconds: number;
  otpExpiresAt: string;
  resendAvailableInSeconds: number;
  maxAttemptsPerHour: number;
  attemptsRemainingInHour: number;
}

function toUserSummary(user: User): UserSummaryDto {
  return {
    id: toSafeId(user.id),
    email: user.email,
    phone: user.phone ?? null,
    fullName: user.fullName,
    role: user.role,
    status: user.status,
    loyaltyPoints: Number(user.loyaltyPoints ?? 0),
  };
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) {
    return '***';
  }
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export class AuthService {
  private async consumeOtpSendQuota(identifier: string): Promise<number> {
    const key = `otp_limit:${identifier}`;
    let attempts = 1;
    try {
      attempts = await redis.incr(key);
      if (attempts === 1) {
        await redis.expire(key, OTP_RATE_LIMIT_WINDOW_SECONDS);
      }
    } catch (error) {
      logger.warn({ err: error, key }, 'Redis unavailable for OTP rate limiting; skipping check');
      return OTP_MAX_ATTEMPTS_PER_HOUR - 1;
    }

    if (attempts > OTP_MAX_ATTEMPTS_PER_HOUR) {
      throw new AppError({
        statusCode: 429,
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    return Math.max(0, OTP_MAX_ATTEMPTS_PER_HOUR - attempts);
  }

  private async consumeVerifyOtpAttempt(key: string): Promise<void> {
    let attempts = 1;
    try {
      attempts = await redis.incr(key);
      if (attempts === 1) {
        await redis.expire(key, OTP_VERIFY_WINDOW_SECONDS);
      }
    } catch (error) {
      logger.warn({ err: error, key }, 'Redis unavailable for OTP verify rate limiting; skipping check');
      return;
    }

    if (attempts > OTP_VERIFY_MAX_ATTEMPTS) {
      throw new AppError({
        statusCode: 429,
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }
  }

  private async clearVerifyOtpFailures(key: string): Promise<void> {
    try {
      await redis.del(key);
    } catch (error) {
      logger.warn({ err: error, key }, 'Redis unavailable for clearing OTP verify failures');
    }
  }

  async register(input: RegisterInput): Promise<OtpChallengeData> {
    const email = input.email.trim().toLowerCase();
    const phone = normalizeVietnamesePhone(input.phone);
    const fullName = input.fullName.trim();

    const [existingByEmail, existingByPhone] = await Promise.all([
      userRepository.findByEmail(email),
      userRepository.findByPhone(phone),
    ]);

    if (existingByEmail) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        details: [{ field: 'email', reason: 'Email is already registered.' }],
      });
    }

    if (existingByPhone) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        details: [{ field: 'phone', reason: 'Phone number is already registered.' }],
      });
    }

    const attemptsRemainingInHour = await this.consumeOtpSendQuota(email);

    const passwordHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS);
    const otpCode = crypto.randomInt(100000, 1000000).toString();
    const otpHash = jwtService.hashToken(otpCode);
    const otpExpiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000);

    try {
      await sequelize.transaction(
        { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
        async (transaction) => {
          const user = await userRepository.create(
            {
              email,
              phone,
              passwordHash,
              fullName,
              role: UserRole.MEMBER,
              status: UserStatus.PENDING_VERIFY,
              failedAttempts: 0,
              lockedUntil: null,
              loyaltyPoints: 0,
            },
            { transaction },
          );

          await authTokenRepository.create(
            {
              userId: toSafeId(user.id),
              tokenType: AuthTokenType.OTP_VERIFY,
              tokenHash: otpHash,
              expiresAt: otpExpiresAt,
            },
            { transaction },
          );
        },
      );
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        const fields = Object.keys(error.fields ?? {});
        const isPhone = fields.some((f) => f.includes('phone'));
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          details: [
            {
              field: isPhone ? 'phone' : 'email',
              reason: isPhone ? 'Phone number is already registered.' : 'Email is already registered.',
            },
          ],
        });
      }
      throw error;
    }

    if (env.NODE_ENV === 'development' || env.NODE_ENV === 'test') {
      logger.info({ email }, `[DEV OTP] Verification code for ${email}: ${otpCode}`);
    }

    await mailService.sendOtpEmail(email, otpCode, OTP_TTL_SECONDS / 60);

    return {
      identifier: email,
      maskedDestination: maskEmail(email),
      channel: 'EMAIL',
      otpExpiresInSeconds: OTP_TTL_SECONDS,
      otpExpiresAt: otpExpiresAt.toISOString(),
      resendAvailableInSeconds: OTP_RESEND_SECONDS,
      maxAttemptsPerHour: OTP_MAX_ATTEMPTS_PER_HOUR,
      attemptsRemainingInHour,
    };
  }

  async verifyOtp(input: VerifyOtpInput): Promise<AuthTokenData> {
    const rawIdentifier = input.identifier.trim();
    const isEmail = rawIdentifier.includes('@');
    const normalizedIdentifier = isEmail
      ? rawIdentifier.toLowerCase()
      : normalizeVietnamesePhone(rawIdentifier);

    const lookupUser = isEmail
      ? await userRepository.findByEmail(normalizedIdentifier)
      : await userRepository.findByPhone(normalizedIdentifier);
    const rateLimitKey = lookupUser
      ? `otp_verify_limit:user:${toSafeId(lookupUser.id)}`
      : `otp_verify_limit:${normalizedIdentifier}`;

    await this.consumeVerifyOtpAttempt(rateLimitKey);

    const otpHash = jwtService.hashToken(input.otpCode.trim());

    type VerifyOutcome =
      | { status: 'OK'; data: AuthTokenData }
      | { status: 'LOCKED' }
      | { status: 'DISABLED' }
      | { status: 'EXPIRED' }
      | { status: 'INVALID' };

    const outcome = await sequelize.transaction<VerifyOutcome>(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (transaction) => {
        const queryOptions = { transaction, lock: transaction.LOCK.UPDATE };
        const user = isEmail
          ? await userRepository.findByEmail(normalizedIdentifier, queryOptions)
          : await userRepository.findByPhone(normalizedIdentifier, queryOptions);

        if (!user) {
          return { status: 'INVALID' };
        }

        if (user.status === UserStatus.DISABLED) {
          return { status: 'DISABLED' };
        }

        if (
          user.status === UserStatus.LOCKED ||
          (user.lockedUntil && user.lockedUntil.getTime() > Date.now())
        ) {
          return { status: 'LOCKED' };
        }

        const userId = toSafeId(user.id);
        const activeTokens = await authTokenRepository.findActiveByUserAndType(
          userId,
          AuthTokenType.OTP_VERIFY,
          { transaction, lock: transaction.LOCK.UPDATE },
        );

        const matchedToken = activeTokens.find((token) =>
          timingSafeHexEqual(token.tokenHash, otpHash),
        );

        if (!matchedToken) {
          const expiredToken = await authTokenRepository.findOne(
            {
              userId,
              tokenType: AuthTokenType.OTP_VERIFY,
              tokenHash: otpHash,
              usedAt: { [Op.is]: null },
              revokedAt: { [Op.is]: null },
            },
            { transaction },
          );
          return expiredToken ? { status: 'EXPIRED' } : { status: 'INVALID' };
        }

        const now = new Date();
        const updatedCount = await authTokenRepository.updateWhere(
          { usedAt: now, revokedAt: now },
          {
            id: toSafeId(matchedToken.id),
            usedAt: { [Op.is]: null },
            revokedAt: { [Op.is]: null },
          },
          { transaction },
        );

        if (updatedCount !== 1) {
          return { status: 'INVALID' };
        }

        await authTokenRepository.revokeAllForUser(userId, AuthTokenType.OTP_VERIFY, {
          transaction,
        });

        if (user.status === UserStatus.PENDING_VERIFY) {
          await userRepository.updateWhere(
            { status: UserStatus.ACTIVE },
            { id: userId },
            { transaction },
          );
          user.status = UserStatus.ACTIVE;
        }

        const data = await this.issueTokenPair(user, transaction);
        return { status: 'OK', data };
      },
    );

    if (outcome.status === 'LOCKED') {
      throw new AppError({ statusCode: 423, code: 'ACCOUNT_LOCKED' });
    }

    if (outcome.status === 'DISABLED') {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    if (outcome.status === 'EXPIRED') {
      throw new AppError({
        statusCode: 400,
        code: 'TOKEN_EXPIRED',
        details: [{ field: 'otpCode', reason: 'OTP code has expired.' }],
      });
    }

    if (outcome.status === 'INVALID') {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        details: [{ field: 'otpCode', reason: 'Invalid or expired OTP code.' }],
      });
    }

    await this.clearVerifyOtpFailures(rateLimitKey);
    return outcome.data;
  }

  async login(input: LoginInput): Promise<AuthTokenData> {
    const rawIdentifier = input.identifier.trim();
    const isEmail = rawIdentifier.includes('@');

    type LoginOutcome =
      | { status: 'OK'; data: AuthTokenData }
      | { status: 'LOCKED' }
      | { status: 'PENDING_VERIFY' }
      | { status: 'UNAUTHORIZED' };

    const outcome = await sequelize.transaction<LoginOutcome>(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (transaction) => {
        const queryOptions = { transaction, lock: transaction.LOCK.UPDATE };
        const user = isEmail
          ? await userRepository.findByEmail(rawIdentifier.toLowerCase(), queryOptions)
          : await userRepository.findByPhone(normalizeVietnamesePhone(rawIdentifier), queryOptions);

        if (!user) {
          await bcrypt.compare(input.password, DUMMY_PASSWORD_HASH);
          return { status: 'UNAUTHORIZED' };
        }

        const now = Date.now();
        if (user.lockedUntil && user.lockedUntil.getTime() > now) {
          return { status: 'LOCKED' };
        }

        if (user.status === UserStatus.DISABLED) {
          await bcrypt.compare(input.password, DUMMY_PASSWORD_HASH);
          return { status: 'UNAUTHORIZED' };
        }

        const isPasswordValid = await bcrypt.compare(input.password, user.passwordHash);
        const userId = toSafeId(user.id);

        if (!isPasswordValid) {
          const baseAttempts =
            user.lockedUntil && user.lockedUntil.getTime() <= now ? 0 : (user.failedAttempts ?? 0);
          const nextFailedAttempts = baseAttempts + 1;
          const shouldLock = nextFailedAttempts >= LOCKOUT_MAX_ATTEMPTS;

          await userRepository.updateWhere(
            {
              failedAttempts: nextFailedAttempts,
              lockedUntil: shouldLock ? new Date(now + LOCKOUT_DURATION_MS) : null,
              status: shouldLock ? UserStatus.LOCKED : user.status,
            },
            { id: userId },
            { transaction },
          );

          return { status: 'UNAUTHORIZED' };
        }

        if (user.status === UserStatus.PENDING_VERIFY) {
          return { status: 'PENDING_VERIFY' };
        }

        if (user.failedAttempts > 0 || user.lockedUntil || user.status === UserStatus.LOCKED) {
          await userRepository.updateWhere(
            {
              failedAttempts: 0,
              lockedUntil: null,
              status: UserStatus.ACTIVE,
            },
            { id: userId },
            { transaction },
          );
          user.failedAttempts = 0;
          user.lockedUntil = null;
          user.status = UserStatus.ACTIVE;
        }

        const data = await this.issueTokenPair(user, transaction);
        return { status: 'OK', data };
      },
    );

    if (outcome.status === 'LOCKED') {
      throw new AppError({ statusCode: 423, code: 'ACCOUNT_LOCKED' });
    }
    if (outcome.status === 'PENDING_VERIFY') {
      throw new AppError({
        statusCode: 401,
        code: 'UNAUTHORIZED',
        details: [{ field: 'status', reason: 'Account is pending OTP verification.' }],
      });
    }
    if (outcome.status === 'UNAUTHORIZED') {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    return outcome.data;
  }

  async refresh(input: RefreshInput): Promise<AuthTokenData> {
    const payload = jwtService.verifyRefreshToken(input.refreshToken);
    const tokenHash = jwtService.hashToken(input.refreshToken);

    const outcome = await sequelize.transaction<
      { status: 'OK'; data: AuthTokenData } | { status: 'REPLAY' } | { status: 'UNAUTHORIZED' }
    >(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (transaction) => {
        const user = await userRepository.findById(payload.sub, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!user || user.status !== UserStatus.ACTIVE) {
          return { status: 'UNAUTHORIZED' };
        }

        const storedToken = await authTokenRepository.findActiveToken(
          tokenHash,
          AuthTokenType.REFRESH,
          { transaction, lock: transaction.LOCK.UPDATE },
        );

        if (!storedToken) {
          const existingToken = await authTokenRepository.findOne(
            { tokenHash, tokenType: AuthTokenType.REFRESH },
            { transaction },
          );
          if (!existingToken) {
            return { status: 'UNAUTHORIZED' };
          }

          await authTokenRepository.revokeAllForUser(payload.sub, AuthTokenType.REFRESH, {
            transaction,
          });
          return { status: 'REPLAY' };
        }

        const now = new Date();
        const updatedCount = await authTokenRepository.updateWhere(
          { usedAt: now, revokedAt: now },
          {
            id: toSafeId(storedToken.id),
            usedAt: { [Op.is]: null },
            revokedAt: { [Op.is]: null },
          },
          { transaction },
        );

        if (updatedCount !== 1) {
          await authTokenRepository.revokeAllForUser(payload.sub, AuthTokenType.REFRESH, {
            transaction,
          });
          return { status: 'REPLAY' };
        }

        const data = await this.issueTokenPair(user, transaction);
        return { status: 'OK', data };
      },
    );

    if (outcome.status === 'REPLAY' || outcome.status === 'UNAUTHORIZED') {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    return outcome.data;
  }

  async logout(
    userId: number,
    accessToken: string,
    accessTokenExpiresAt: number | undefined,
    input: LogoutInput,
  ): Promise<void> {
    const refreshToken = input.refreshToken?.trim();

    if (input.allDevices || refreshToken) {
      const now = new Date();
      await sequelize.transaction(
        { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
        async (transaction) => {
          await userRepository.findById(userId, {
            transaction,
            lock: transaction.LOCK.UPDATE,
          });

          if (input.allDevices) {
            await authTokenRepository.revokeAllForUser(userId, AuthTokenType.REFRESH, {
              transaction,
            });
            return;
          }

          if (!refreshToken) {
            return;
          }

          const storedToken = await authTokenRepository.findOne(
            {
              userId,
              tokenType: AuthTokenType.REFRESH,
              tokenHash: jwtService.hashToken(refreshToken),
              usedAt: { [Op.is]: null },
              revokedAt: { [Op.is]: null },
            },
            { transaction, lock: transaction.LOCK.UPDATE },
          );
          if (!storedToken) {
            return;
          }

          await authTokenRepository.updateWhere(
            { revokedAt: now },
            {
              id: toSafeId(storedToken.id),
              userId,
              tokenType: AuthTokenType.REFRESH,
              revokedAt: { [Op.is]: null },
            },
            { transaction },
          );
        },
      );
    }

    await tokenBlacklistService.blacklist(accessToken, accessTokenExpiresAt);
  }

  private async issueTokenPair(user: User, transaction?: Transaction): Promise<AuthTokenData> {
    const userId = toSafeId(user.id);
    const claims = {
      id: userId,
      email: user.email,
      role: user.role,
    };

    const accessToken = jwtService.signAccessToken(claims);
    const { token: refreshToken, expiresAt } = jwtService.signRefreshToken(claims);

    await authTokenRepository.create(
      {
        userId,
        tokenType: AuthTokenType.REFRESH,
        tokenHash: jwtService.hashToken(refreshToken),
        expiresAt,
      },
      transaction ? { transaction } : undefined,
    );

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
      user: toUserSummary(user),
    };
  }
}

export const authService = new AuthService();
