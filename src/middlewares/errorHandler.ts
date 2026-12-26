import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { i18next } from '../config/i18n.js';
import { logger } from '../config/logger.js';
import { AppError, type ErrorDetail, sendError } from '../modules/common/apiResponse.js';

function translate(req: Request, key: string, fallback: string): string {
  if (typeof req.t === 'function') {
    return req.t(key, { defaultValue: fallback });
  }
  const headerLang = req.header('accept-language')?.split(',')[0]?.trim().slice(0, 2);
  const lng = headerLang === 'en' ? 'en' : 'vi';
  return i18next.t(key, { lng, defaultValue: fallback });
}

function isJsonSyntaxError(err: unknown): err is SyntaxError & { status?: number; type?: string } {
  return (
    err instanceof SyntaxError &&
    typeof (err as { status?: number }).status === 'number' &&
    (err as { status?: number }).status === 400
  );
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof ZodError) {
    const details: ErrorDetail[] = err.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join('.') : undefined,
      reason: issue.message,
    }));

    sendError(req, res, {
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: translate(req, 'errors.VALIDATION_FAILED', 'Input validation failed.'),
      details,
    });
    return;
  }

  if (err instanceof AppError) {
    const fallbackMessage = err.message !== err.code ? err.message : err.code;
    const translatedMessage = translate(req, `errors.${err.code}`, fallbackMessage);

    sendError(req, res, {
      statusCode: err.statusCode,
      code: err.code,
      message: translatedMessage,
      details: err.details,
      repriceChange: err.repriceChange,
    });
    return;
  }

  if (isJsonSyntaxError(err)) {
    sendError(req, res, {
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: translate(req, 'common.invalidJson', 'Malformed JSON request body.'),
    });
    return;
  }

  logger.error({ err, requestId: req.requestId }, 'Unhandled error');

  sendError(req, res, {
    statusCode: 500,
    code: 'INTERNAL_SERVER_ERROR',
    message: translate(req, 'errors.INTERNAL_SERVER_ERROR', 'Internal server error.'),
  });
}
