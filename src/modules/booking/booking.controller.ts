import type { Request, Response } from 'express';
import { i18next } from '../../config/i18n.js';
import { sendSuccess } from '../common/apiResponse.js';
import { resolveRequestLocale } from '../flight/flight-common.js';
import type { SupportedLocale } from '../flight/flight-search.timezone.js';
import type { CreateBookingInput } from './booking.schema.js';
import { isIdempotencyKeyValid } from './booking.schema.js';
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
      sessionId: input.sessionId ?? req.header('X-Session-Id') ?? null,
      userId: req.user?.id ?? null,
      ipAddress: req.ip ?? null,
      locale,
    });
    sendSuccess(req, res, data, 201);
  }
}
