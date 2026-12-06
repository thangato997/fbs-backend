import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id')?.trim();
  const requestId =
    incoming && incoming.length > 0
      ? incoming
      : `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
