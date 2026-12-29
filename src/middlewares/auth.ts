import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { UserRole } from '../database/models/User.model.js';
import { jwtService } from '../modules/auth/jwt.service.js';
import { tokenBlacklistService } from '../modules/auth/token-blacklist.service.js';
import { AppError, asyncHandler } from '../modules/common/apiResponse.js';

function extractBearerToken(req: Request): string | null {
  const authHeader = req.header('authorization');
  if (!authHeader) {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

export const authenticateJwt: RequestHandler = asyncHandler(async (req: Request, _res, next) => {
  const token = extractBearerToken(req);
  if (!token) {
    throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
  }

  const payload = jwtService.verifyAccessToken(token);
  if (await tokenBlacklistService.isBlacklisted(token)) {
    throw new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
  }

  req.user = {
    id: payload.sub,
    email: payload.email,
    role: payload.role,
  };
  req.accessToken = {
    token,
    expiresAt: payload.exp,
  };
  next();
});

export const optionalAuthenticateJwt: RequestHandler = (req, res, next) => {
  if (!req.header('authorization')) {
    next();
    return;
  }
  authenticateJwt(req, res, next);
};

export function requireRoles(...allowedRoles: UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError({ statusCode: 401, code: 'UNAUTHORIZED' }));
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(new AppError({ statusCode: 403, code: 'FORBIDDEN' }));
      return;
    }

    next();
  };
}
