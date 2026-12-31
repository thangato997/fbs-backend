import type { Request, Response } from 'express';
import { i18next } from '../../config/i18n.js';
import { sendSuccess } from '../common/apiResponse.js';
import { isIdempotencyKeyValid } from '../common/idempotency.js';
import { resolveRequestLocale } from '../flight/flight-common.js';
import type { SupportedLocale } from '../flight/flight-search.timezone.js';
import type { CreateBookingInput } from './booking.schema.js';
import { type BookingService } from './booking.service.js';
import { buildValidationError } from './booking.validation.js';

function readIdempotencyKey(req: Request, locale: SupportedLocale): string {
  const value = req.header('Idempotency-Key')?.trim();
  if (!value) {
    throw buildValidationError(
      'Idempotency-Key',
      i18next.t('booking.errors.idempotencyKeyRequired', { lng: locale }),
    );
  }
  if (!isIdempotencyKeyValid(value)) {
    throw buildValidationError(
      'Idempotency-Key',
      i18next.t('booking.errors.idempotencyKeyInvalid', { lng: locale }),
    );
  }
  return value;
}

const MAX_SESSION_ID_LENGTH = 64;

function readSessionId(
  req: Request,
  input: CreateBookingInput,
  locale: SupportedLocale,
): string | null {
  if (input.sessionId) {
    return input.sessionId;
  }
  const headerValue = req.header('X-Session-Id')?.trim();
  if (!headerValue) {
    return null;
  }
  if (headerValue.length > MAX_SESSION_ID_LENGTH) {
    throw buildValidationError(
      'X-Session-Id',
      i18next.t('booking.errors.sessionIdInvalid', { lng: locale }),
    );
  }
  return headerValue;
}

export class BookingController {
  private readonly bookingService: BookingService;

  constructor(bookingService: BookingService) {
    this.bookingService = bookingService;
  }

  async createBooking(req: Request, res: Response): Promise<void> {
    const locale = resolveRequestLocale(req);
    const input = req.body as CreateBookingInput;
    const data = await this.bookingService.createBooking({
      input,
      idempotencyKey: readIdempotencyKey(req, locale),
      sessionId: readSessionId(req, input, locale),
      userId: req.user?.id ?? null,
      ipAddress: req.ip ?? null,
      locale,
    });
    sendSuccess(req, res, data, 201);
  }
}
