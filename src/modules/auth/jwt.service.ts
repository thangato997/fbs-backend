import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { UserRole } from '../../database/models/User.model.js';
import { AppError } from '../common/apiResponse.js';

export interface JwtUserClaims {
  id: number;
  email: string;
  role: UserRole;
}

export interface AccessTokenPayload {
  sub: number;
  email: string;
  role: UserRole;
  type: 'access';
  jti?: string;
  iat?: number;
  exp?: number;
}

export interface RefreshTokenPayload {
  sub: number;
  email: string;
  role: UserRole;
  type: 'refresh';
  jti: string;
  iat?: number;
  exp?: number;
}

function isValidRole(value: unknown): value is UserRole {
  return typeof value === 'string' && Object.values(UserRole).includes(value as UserRole);
}

export class JwtService {
  signAccessToken(user: JwtUserClaims): string {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      type: 'access',
      jti: crypto.randomUUID(),
    };

    return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    });
  }

  signRefreshToken(user: JwtUserClaims): { token: string; expiresAt: Date } {
    const payload: RefreshTokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      type: 'refresh',
      jti: crypto.randomUUID(),
    };

    const token = jwt.sign(payload, env.JWT_REFRESH_SECRET, {
      algorithm: 'HS256',
      expiresIn: env.JWT_REFRESH_EXPIRES_IN,
    });
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN * 1000);

    return { token, expiresAt };
  }

  verifyAccessToken(token: string): AccessTokenPayload {
    const decoded = this.verifyToken(token, env.JWT_ACCESS_SECRET);
    const sub = Number(decoded.sub);
    if (
      decoded.type !== 'access' ||
      !Number.isSafeInteger(sub) ||
      sub <= 0 ||
      typeof decoded.email !== 'string' ||
      !isValidRole(decoded.role) ||
      (decoded.jti !== undefined && typeof decoded.jti !== 'string') ||
      typeof decoded.exp !== 'number' ||
      !Number.isFinite(decoded.exp)
    ) {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    return {
      sub,
      email: decoded.email,
      role: decoded.role,
      type: 'access',
      ...(typeof decoded.jti === 'string' ? { jti: decoded.jti } : {}),
      iat: decoded.iat,
      exp: decoded.exp,
    };
  }

  verifyRefreshToken(token: string): RefreshTokenPayload {
    const decoded = this.verifyToken(token, env.JWT_REFRESH_SECRET);
    const sub = Number(decoded.sub);
    if (
      decoded.type !== 'refresh' ||
      !Number.isSafeInteger(sub) ||
      sub <= 0 ||
      typeof decoded.email !== 'string' ||
      !isValidRole(decoded.role) ||
      typeof decoded.jti !== 'string'
    ) {
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }

    return {
      sub,
      email: decoded.email,
      role: decoded.role,
      type: 'refresh',
      jti: decoded.jti,
      iat: decoded.iat,
      exp: decoded.exp,
    };
  }

  hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private verifyToken(token: string, secret: string): jwt.JwtPayload {
    try {
      const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
      if (!decoded || typeof decoded === 'string') {
        throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
      }
      return decoded;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError({ statusCode: 401, code: 'TOKEN_EXPIRED' });
      }
      throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
    }
  }
}

export const jwtService = new JwtService();
