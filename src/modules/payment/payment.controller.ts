import type { Request, Response } from 'express';
import { i18next } from '../../config/i18n.js';
import { logger } from '../../config/logger.js';
import { AppError, sendSuccess } from '../common/apiResponse.js';
import { isIdempotencyKeyValid } from '../common/idempotency.js';
import { resolveRequestLocale } from '../flight/flight-common.js';
import type { SupportedLocale } from '../flight/flight-search.timezone.js';
import type { InitiatePaymentInput } from './payment.schema.js';
import { type PaymentService, type VnpayWebhookResult } from './payment.service.js';
import { normalizeVnpayParams } from './vnpay.util.js';

function readIdempotencyKey(req: Request, locale: SupportedLocale): string {
  const value = req.header('Idempotency-Key')?.trim();
  if (!value) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: [
        {
          field: 'Idempotency-Key',
          reason: i18next.t('payment.errors.idempotencyKeyRequired', { lng: locale }),
        },
      ],
    });
  }
  if (!isIdempotencyKeyValid(value)) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      details: [
        {
          field: 'Idempotency-Key',
          reason: i18next.t('payment.errors.idempotencyKeyInvalid', { lng: locale }),
        },
      ],
    });
  }
  return value;
}

function buildValidationError(field: string, reason: string): AppError {
  return new AppError({
    statusCode: 400,
    code: 'VALIDATION_FAILED',
    details: [{ field, reason }],
  });
}

function mapVnpayIpnResponse(result: VnpayWebhookResult): { RspCode: string; Message: string } {
  switch (result.outcome) {
    case 'MISSING_FIELDS':
      return { RspCode: '99', Message: 'Input data required' };
    case 'INVALID_SIGNATURE':
      return { RspCode: '97', Message: 'Invalid signature' };
    case 'ORDER_NOT_FOUND':
      return { RspCode: '01', Message: 'Order not found' };
    case 'INVALID_AMOUNT':
      return { RspCode: '04', Message: 'Invalid amount' };
    case 'PROCESSED':
      if (result.duplicate) {
        return { RspCode: '02', Message: 'Order already confirmed' };
      }
      return { RspCode: '00', Message: 'Confirm Success' };
  }
}

export class PaymentController {
  private readonly paymentService: PaymentService;

  constructor(paymentService: PaymentService) {
    this.paymentService = paymentService;
  }

  async initiatePayment(req: Request, res: Response): Promise<void> {
    const locale = resolveRequestLocale(req);
    const input = req.body as InitiatePaymentInput;
    const data = await this.paymentService.initiatePayment({
      input,
      idempotencyKey: readIdempotencyKey(req, locale),
      ipAddress: req.ip ?? null,
      locale,
    });
    sendSuccess(req, res, data, 200);
  }

  /**
   * VNPay Sandbox v2.1.0 IPN endpoint (GET query string).
   * VNPay expects HTTP 200 with { RspCode, Message } for every outcome, including bad signatures.
   */
  async handleVnpayIpnGet(req: Request, res: Response): Promise<void> {
    try {
      const params = normalizeVnpayParams(req.query);
      const result = await this.paymentService.processVnpayWebhook({
        params,
        ipAddress: req.ip ?? null,
        source: 'GET',
      });
      res.status(200).json(mapVnpayIpnResponse(result));
    } catch (error) {
      logger.error({ err: error, requestId: req.requestId }, 'Unhandled error in VNPay GET IPN');
      res.status(200).json({ RspCode: '99', Message: 'Unknown error' });
    }
  }

  async handlePaymentWebhook(req: Request, res: Response): Promise<void> {
    const locale = resolveRequestLocale(req);
    if (req.params.gateway !== 'vnpay') {
      throw buildValidationError(
        'gateway',
        i18next.t('payment.errors.gatewayNotSupported', {
          lng: locale,
          gateway: req.params.gateway ?? '',
        }),
      );
    }

    const params = normalizeVnpayParams(req.body);
    const result = await this.paymentService.processVnpayWebhook({
      params,
      ipAddress: req.ip ?? null,
      source: 'POST',
    });

    switch (result.outcome) {
      case 'MISSING_FIELDS':
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          details: result.missingFields.map((field) => ({
            field,
            reason: i18next.t('payment.errors.missingWebhookField', { lng: locale, field }),
          })),
        });
      case 'INVALID_SIGNATURE':
        throw new AppError({
          statusCode: 401,
          code: 'UNAUTHORIZED',
          details: [
            {
              field: 'vnp_SecureHash',
              reason: i18next.t('payment.errors.invalidWebhookSignature', { lng: locale }),
            },
          ],
        });
      case 'ORDER_NOT_FOUND':
        throw buildValidationError(
          'vnp_TxnRef',
          i18next.t('payment.errors.transactionNotFound', {
            lng: locale,
            transactionRef: result.transactionRef,
          }),
        );
      case 'INVALID_AMOUNT':
        throw buildValidationError(
          'vnp_Amount',
          i18next.t('payment.errors.amountMismatch', { lng: locale }),
        );
      case 'PROCESSED':
        sendSuccess(
          req,
          res,
          {
            received: true,
            transactionRef: result.transactionRef,
            bookingStatus: result.bookingStatus,
          },
          200,
        );
        return;
    }
  }
}
