import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { UserRole } from '../database/models/User.model.js';
import { jwtService } from '../modules/auth/jwt.service.js';
import { AppError } from '../modules/common/apiResponse.js';

function extractBearerToken(req: Request): string | null {
  const authHeader = req.header('authorization');
  if (!authHeader) {
    return null;
  }

  const [scheme, token] = authHeader.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    return null;
  }

  return token.trim();
}

export const authenticateJwt: RequestHandler = (
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  const token = extractBearerToken(req);
  if (!token) {
    next(new AppError({ statusCode: 401, code: 'UNAUTHORIZED' }));
    return;
  }

  try {
    const payload = jwtService.verifyAccessToken(token);
    req.user = {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
    };
    next();
  } catch (error) {
    next(error);
  }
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
