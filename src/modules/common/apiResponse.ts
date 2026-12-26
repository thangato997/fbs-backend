import type { NextFunction, Request, RequestHandler, Response } from 'express';

export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'PASSENGER_AGE_MISMATCH',
  'PASSPORT_EXPIRY_INVALID',
  'EXIT_ROW_RESTRICTED',
  'VOUCHER_INVALID',
  'UNAUTHORIZED',
  'TOKEN_EXPIRED',
  'FORBIDDEN',
  'BOOKING_NOT_FOUND',
  'PRICE_CHANGED',
  'OUT_OF_SEATS',
  'SEAT_ALREADY_LOCKED',
  'IDEMPOTENCY_CONFLICT',
  'TTL_EXPIRED',
  'REFUND_NOT_ALLOWED',
  'EXCHANGE_NOT_ALLOWED',
  'VAT_WINDOW_EXPIRED',
  'ACCOUNT_LOCKED',
  'RATE_LIMIT_EXCEEDED',
  'NOT_FOUND',
  'INTERNAL_SERVER_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ResponseMeta {
  timestamp: string;
  requestId: string;
}

export interface PageMeta {
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

export interface ApiResponse<T> {
  success: true;
  data: T;
  meta: ResponseMeta;
}

export interface ErrorDetail {
  field?: string;
  reason: string;
}

export interface RepriceChange {
  oldTotalAmount: number;
  newTotalAmount: number;
  priceDifference: number;
  newRepriceToken: string;
  expiresAt: string;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: ErrorCode;
    message: string;
    details?: ErrorDetail[];
    repriceChange?: RepriceChange;
  };
  meta: ResponseMeta;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: ErrorDetail[];
  public readonly repriceChange?: RepriceChange;

  constructor(options: {
    statusCode: number;
    code: ErrorCode;
    message?: string;
    details?: ErrorDetail[];
    repriceChange?: RepriceChange;
  }) {
    super(options.message ?? options.code);
    this.name = 'AppError';
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.details = options.details;
    this.repriceChange = options.repriceChange;
  }
}

export function buildMeta(req: Request): ResponseMeta {
  return {
    timestamp: new Date().toISOString(),
    requestId: req.requestId || 'unknown',
  };
}

export function sendSuccess<T>(
  req: Request,
  res: Response,
  data: T,
  statusCode = 200,
): Response<ApiResponse<T>> {
  return res.status(statusCode).json({
    success: true,
    data,
    meta: buildMeta(req),
  });
}

export function sendError(
  req: Request,
  res: Response,
  options: {
    statusCode: number;
    code: ErrorCode;
    message: string;
    details?: ErrorDetail[];
    repriceChange?: RepriceChange;
  },
): Response<ApiErrorResponse> {
  const payload: ApiErrorResponse = {
    success: false,
    error: {
      code: options.code,
      message: options.message,
      ...(options.details && options.details.length > 0 ? { details: options.details } : {}),
      ...(options.repriceChange ? { repriceChange: options.repriceChange } : {}),
    },
    meta: buildMeta(req),
  };

  return res.status(options.statusCode).json(payload);
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
