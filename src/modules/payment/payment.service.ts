import { createHash, randomUUID } from 'node:crypto';
import { Decimal } from 'decimal.js';
import { Transaction, UniqueConstraintError } from 'sequelize';
import { env } from '../../config/env.js';
import { i18next } from '../../config/i18n.js';
import { logger } from '../../config/logger.js';
import {
  auditLogRepository,
  bookingRepository,
  BookingStatus,
  paymentRepository,
  PaymentStatus,
  toSafeId,
  toVndNumber,
  type Booking,
  type Payment,
  type VatInvoiceInfo,
} from '../../database/index.js';
import { sequelize } from '../../database/sequelize.js';
import {
  publishTicketIssueRequested,
  type TicketIssueRequestedEvent,
} from '../booking/booking.events.js';
import { AppError } from '../common/apiResponse.js';
import type { Clock } from '../flight/flight-common.js';
import type { SupportedLocale } from '../flight/flight-search.timezone.js';
import {
  isAllowedReturnUrl,
  parseAllowedReturnOrigins,
  type InitiatePaymentInput,
} from './payment.schema.js';
import {
  buildVnpayPaymentUrl,
  findMissingVnpayFields,
  formatVnpayDateTime,
  normalizeVnpayIpAddress,
  VNPAY_COMMAND,
  VNPAY_VERSION,
  verifyVnpaySignature,
  type VnpayParams,
} from './vnpay.util.js';

export interface VnpayConfig {
  tmnCode: string;
  hashSecret: string;
  paymentUrl: string;
}

export interface PaymentServiceOptions {
  clock?: Clock;
  vnpayConfig?: VnpayConfig;
  allowedReturnOrigins?: string[];
  requireHttpsReturnUrl?: boolean;
}

export interface InitiatePaymentContext {
  input: InitiatePaymentInput;
  idempotencyKey: string;
  ipAddress: string | null;
  locale: SupportedLocale;
}

export interface InitiatePaymentDataDto {
  paymentId: number;
  transactionRef: string;
  bookingId: number;
  pnrCode: string;
  paymentMethod: string;
  amount: number;
  currency: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  paymentUrl: string | null;
  qrCodeData: string | null;
  qrImageUrl: string | null;
  ttlExpiresAt: string;
}

export interface VnpayWebhookContext {
  params: Record<string, string>;
  ipAddress: string | null;
  source: 'GET' | 'POST';
}

export type VnpayWebhookResult =
  | { outcome: 'MISSING_FIELDS'; missingFields: string[] }
  | { outcome: 'INVALID_SIGNATURE' }
  | { outcome: 'ORDER_NOT_FOUND'; transactionRef: string }
  | { outcome: 'INVALID_AMOUNT'; transactionRef: string }
  | {
      outcome: 'PROCESSED';
      transactionRef: string;
      bookingId: number;
      bookingStatus: BookingStatus;
      paymentStatus: PaymentStatus;
      duplicate: boolean;
      latePayment: boolean;
      ticketIssueRequested: boolean;
    };

const VNPAY_BANK_CODE_BY_METHOD: Record<string, string> = {
  VNPAY_QR: 'VNPAYQR',
  NAPAS_ATM: 'VNBANK',
  CARD_INTL: 'INTCARD',
};

const VNPAY_ORDER_TYPE = 'other';
const VNPAY_CURRENCY = 'VND';
const GATEWAY_TRANS_ID_MAX_LENGTH = 100;

type WebhookTxResult =
  | { kind: 'order_not_found' }
  | { kind: 'invalid_amount' }
  | {
      kind: 'processed';
      transactionRef: string;
      bookingId: number;
      bookingStatus: BookingStatus;
      paymentStatus: PaymentStatus;
      duplicate: boolean;
      latePayment: boolean;
      ticketIssuePayload: TicketIssueRequestedEvent | null;
    };

interface WebhookTransactionArgs {
  transaction: Transaction;
  booking: Booking;
  payment: Payment;
  bookingId: number;
  gatewayTransId: string | null;
  responseCode: string;
  transactionStatus: string | null;
  rawCallback: Record<string, string>;
  ipAddress: string | null;
  now: Date;
}

interface ApplyWebhookTransactionArgs {
  initialPayment: Payment;
  rawAmount: string;
  responseCode: string;
  transactionStatus: string | null;
  gatewayTransId: string | null;
  rawCallback: Record<string, string>;
  ipAddress: string | null;
  now: Date;
}

function loadVnpayConfig(): VnpayConfig {
  return {
    tmnCode: env.VNPAY_TMN_CODE,
    hashSecret: env.VNPAY_HASH_SECRET,
    paymentUrl: env.VNPAY_PAYMENT_URL,
  };
}

function resolveVnpayBankCode(paymentMethod: string): string | null {
  return VNPAY_BANK_CODE_BY_METHOD[paymentMethod] ?? null;
}

function buildValidationError(field: string, reason: string): AppError {
  return new AppError({
    statusCode: 400,
    code: 'VALIDATION_FAILED',
    details: [{ field, reason }],
  });
}

function buildBookingNotFoundError(reason: string): AppError {
  return new AppError({
    statusCode: 400,
    code: 'BOOKING_NOT_FOUND',
    details: [{ field: 'bookingId', reason }],
  });
}

function buildInvalidBookingStateError(reason: string): AppError {
  return new AppError({
    statusCode: 409,
    code: 'VALIDATION_FAILED',
    details: [{ field: 'bookingId', reason }],
  });
}

function buildPaymentRequestFingerprint(input: InitiatePaymentInput): string {
  const vatInvoice =
    input.vatInvoice === undefined
      ? null
      : input.vatInvoice.required
        ? {
            required: true,
            taxCode: input.vatInvoice.taxCode ?? null,
            companyName: input.vatInvoice.companyName ?? null,
            address: input.vatInvoice.address ?? null,
            email: input.vatInvoice.email ?? null,
          }
        : { required: false };
  return createHash('sha256')
    .update(
      JSON.stringify({
        bookingId: input.bookingId,
        paymentMethod: input.paymentMethod,
        returnUrl: input.returnUrl,
        vatInvoice,
      }),
    )
    .digest('hex');
}

function isIdempotencyKeyViolation(error: unknown): boolean {
  if (!(error instanceof UniqueConstraintError)) {
    return false;
  }
  return (
    error.message.includes('idempotency_key') ||
    Object.keys(error.fields).some((field) => field.includes('idempotency_key'))
  );
}

function generateTransactionRef(bookingCode: string): string {
  const randomPart = randomUUID().replace(/-/g, '').slice(0, 24).toUpperCase();
  return `${bookingCode.toUpperCase()}${randomPart}`;
}

function toValidDate(value: Date | string | null | undefined, fallback: Date): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) {
      return parsed;
    }
  }
  return fallback;
}

function toIsoDate(value: Date | string): string {
  return new Date(value).toISOString();
}

function toInitiateStatus(status: PaymentStatus): 'PENDING' | 'SUCCESS' | 'FAILED' {
  if (status === PaymentStatus.PENDING) {
    return 'PENDING';
  }
  if (status === PaymentStatus.SUCCESS) {
    return 'SUCCESS';
  }
  // REFUNDED cannot be represented in InitiatePaymentData.status (PENDING/SUCCESS/FAILED).
  return 'FAILED';
}

function buildVatInvoiceInfo(input: InitiatePaymentInput): VatInvoiceInfo | null {
  const vat = input.vatInvoice;
  if (!vat?.required) {
    return null;
  }
  if (!vat.taxCode || !vat.companyName || !vat.address || !vat.email) {
    // Schema validation already rejects this path; guard for type safety.
    throw buildValidationError('vatInvoice', 'VAT invoice information is incomplete');
  }
  return {
    taxCode: vat.taxCode,
    companyName: vat.companyName,
    address: vat.address,
    email: vat.email,
  };
}

function truncateGatewayTransId(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.slice(0, GATEWAY_TRANS_ID_MAX_LENGTH);
}

function buildProcessedResult(
  transactionRef: string,
  bookingId: number,
  overrides: {
    bookingStatus: BookingStatus;
    paymentStatus: PaymentStatus;
    duplicate: boolean;
    latePayment: boolean;
    ticketIssuePayload: TicketIssueRequestedEvent | null;
  },
): WebhookTxResult {
  return {
    kind: 'processed',
    transactionRef,
    bookingId,
    ...overrides,
  };
}

export class PaymentService {
  private readonly clock: Clock;
  private readonly vnpayConfig: VnpayConfig;
  private readonly allowedReturnOrigins: ReadonlySet<string>;
  private readonly requireHttpsReturnUrl: boolean;

  constructor(options: PaymentServiceOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
    this.vnpayConfig = options.vnpayConfig ?? loadVnpayConfig();
    this.allowedReturnOrigins =
      options.allowedReturnOrigins !== undefined
        ? new Set(
            options.allowedReturnOrigins
              .map((entry) => {
                try {
                  return new URL(entry).origin;
                } catch {
                  return null;
                }
              })
              .filter((origin): origin is string => origin !== null),
          )
        : parseAllowedReturnOrigins(env.PAYMENT_ALLOWED_RETURN_ORIGINS, env.FRONTEND_URL);
    this.requireHttpsReturnUrl =
      options.requireHttpsReturnUrl ?? env.NODE_ENV === 'production';
  }

  async initiatePayment(context: InitiatePaymentContext): Promise<InitiatePaymentDataDto> {
    const { input, idempotencyKey, locale } = context;
    const now = this.clock();

    if (!resolveVnpayBankCode(input.paymentMethod)) {
      throw buildValidationError(
        'paymentMethod',
        i18next.t('payment.errors.unsupportedPaymentMethod', {
          lng: locale,
          method: input.paymentMethod,
        }),
      );
    }

    if (
      !isAllowedReturnUrl(input.returnUrl, this.allowedReturnOrigins, this.requireHttpsReturnUrl)
    ) {
      throw buildValidationError(
        'returnUrl',
        i18next.t('payment.errors.returnUrlNotAllowed', { lng: locale }),
      );
    }

    const existing = await paymentRepository.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      return this.replayInitiation(existing, context, now);
    }

    let result: { payment: Payment; booking: Booking };
    try {
      result = await sequelize.transaction(
        { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
        async (transaction) => {
          const booking = await bookingRepository.findByIdForUpdate(input.bookingId, transaction);
          if (!booking) {
            throw buildBookingNotFoundError(
              i18next.t('payment.errors.bookingNotFound', {
                lng: locale,
                bookingId: input.bookingId,
              }),
            );
          }

          const existingInTransaction = await paymentRepository.findByIdempotencyKey(
            idempotencyKey,
            { transaction },
          );
          if (existingInTransaction) {
            await this.assertIdempotencyMatches(existingInTransaction, input, transaction);
            if (existingInTransaction.status === PaymentStatus.PENDING) {
              this.assertBookingPayable(booking, now, locale);
            }
            return { payment: existingInTransaction, booking };
          }

          this.assertBookingPayable(booking, now, locale);

          if (input.vatInvoice !== undefined) {
            const vatInvoiceInfo = buildVatInvoiceInfo(input);
            const shouldUpdate =
              vatInvoiceInfo !== null || booking.vatInvoiceInfo !== null;
            if (shouldUpdate) {
              const updated = await bookingRepository.updateWhere(
                { vatInvoiceInfo },
                { id: toSafeId(booking.id) },
                { transaction },
              );
              if (updated !== 1) {
                throw new Error(
                  `Booking ${String(booking.id)} VAT invoice information could not be updated`,
                );
              }
              booking.vatInvoiceInfo = vatInvoiceInfo;
            }
          }

          const transactionRef = generateTransactionRef(booking.bookingCode);
          const payment = await paymentRepository.create(
            {
              bookingId: booking.id,
              paymentGateway: input.paymentMethod,
              transactionRef,
              gatewayTransId: null,
              idempotencyKey,
              amount: booking.grandTotal,
              status: PaymentStatus.PENDING,
              rawCallback: null,
              paidAt: null,
              createdAt: now,
            },
            { transaction },
          );

          const userId =
            booking.userId === null || booking.userId === undefined
              ? null
              : toSafeId(booking.userId);
          await auditLogRepository.append(
            {
              userId,
              action: 'PAYMENT_INITIATED',
              entityName: 'payments',
              entityId: toSafeId(payment.id),
              oldValues: null,
              newValues: {
                bookingId: toSafeId(booking.id),
                pnrCode: booking.bookingCode,
                paymentGateway: input.paymentMethod,
                transactionRef,
                amount: toVndNumber(payment.amount),
                status: PaymentStatus.PENDING,
                returnUrl: input.returnUrl,
                requestFingerprint: buildPaymentRequestFingerprint(input),
              },
              ipAddress: context.ipAddress,
            },
            { transaction },
          );

          return { payment, booking };
        },
      );
    } catch (error) {
      if (isIdempotencyKeyViolation(error)) {
        const raced = await paymentRepository.findByIdempotencyKey(idempotencyKey);
        if (raced) {
          return this.replayInitiation(raced, context, now);
        }
      }
      throw error;
    }

    return this.toInitiatePaymentData(result.payment, result.booking, context, now);
  }

  async processVnpayWebhook(context: VnpayWebhookContext): Promise<VnpayWebhookResult> {
    const { params, ipAddress } = context;
    const missingFields = findMissingVnpayFields(params);
    if (missingFields.length > 0) {
      return { outcome: 'MISSING_FIELDS', missingFields };
    }

    const transactionRef = (params.vnp_TxnRef ?? '').trim();
    if (!verifyVnpaySignature(params, params.vnp_SecureHash, this.vnpayConfig.hashSecret)) {
      logger.warn(
        { ipAddress, transactionRef, source: context.source },
        'Invalid VNPay webhook signature',
      );
      return { outcome: 'INVALID_SIGNATURE' };
    }

    const providedTmnCode = (params.vnp_TmnCode ?? '').trim();
    if (providedTmnCode && providedTmnCode !== this.vnpayConfig.tmnCode) {
      logger.warn(
        { ipAddress, transactionRef, source: context.source },
        'VNPay webhook vnp_TmnCode mismatch',
      );
      return { outcome: 'INVALID_SIGNATURE' };
    }

    const rawAmount = (params.vnp_Amount ?? '').trim();
    if (!/^\d+$/.test(rawAmount)) {
      logger.warn({ ipAddress, transactionRef }, 'VNPay webhook has a malformed vnp_Amount');
      return { outcome: 'INVALID_AMOUNT', transactionRef };
    }

    const responseCode = (params.vnp_ResponseCode ?? '').trim();
    const rawTransactionStatus = (params.vnp_TransactionStatus ?? '').trim();
    const transactionStatus = rawTransactionStatus || null;
    const initialPayment = await paymentRepository.findByTransactionRef(transactionRef);
    if (!initialPayment) {
      return { outcome: 'ORDER_NOT_FOUND', transactionRef };
    }

    const now = this.clock();
    const txResult = await this.applyWebhookTransaction({
      initialPayment,
      rawAmount,
      responseCode,
      transactionStatus,
      gatewayTransId: truncateGatewayTransId(params.vnp_TransactionNo),
      rawCallback: { ...params },
      ipAddress,
      now,
    });

    if (txResult.kind === 'order_not_found') {
      return { outcome: 'ORDER_NOT_FOUND', transactionRef };
    }
    if (txResult.kind === 'invalid_amount') {
      logger.warn({ ipAddress, transactionRef }, 'VNPay webhook amount does not match booking total');
      return { outcome: 'INVALID_AMOUNT', transactionRef };
    }

    if (txResult.latePayment) {
      logger.warn(
        {
          bookingId: txResult.bookingId,
          transactionRef: txResult.transactionRef,
        },
        'LATE_PAYMENT detected (BR-13): payment received after booking EXPIRED; CSKH alert required, no auto-ticketing',
      );
    }
    if (txResult.ticketIssuePayload) {
      publishTicketIssueRequested(txResult.ticketIssuePayload);
    }

    return {
      outcome: 'PROCESSED',
      transactionRef: txResult.transactionRef,
      bookingId: txResult.bookingId,
      bookingStatus: txResult.bookingStatus,
      paymentStatus: txResult.paymentStatus,
      duplicate: txResult.duplicate,
      latePayment: txResult.latePayment,
      ticketIssueRequested: txResult.ticketIssuePayload !== null,
    };
  }

  private async applyWebhookTransaction(
    args: ApplyWebhookTransactionArgs,
  ): Promise<WebhookTxResult> {
    return sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (transaction): Promise<WebhookTxResult> => {
        const bookingId = toSafeId(args.initialPayment.bookingId);
        // Lock the booking first (same order as the TTL cron) to avoid races with EXPIRED (AGENTS.md §4).
        const booking = await bookingRepository.findByIdForUpdate(bookingId, transaction);
        if (!booking) {
          return { kind: 'order_not_found' };
        }
        const payment = await paymentRepository.findById(toSafeId(args.initialPayment.id), {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!payment) {
          return { kind: 'order_not_found' };
        }

        const callbackAmount = new Decimal(args.rawAmount).dividedBy(100);
        if (
          !callbackAmount.eq(new Decimal(payment.amount)) ||
          !callbackAmount.eq(new Decimal(booking.grandTotal))
        ) {
          return { kind: 'invalid_amount' };
        }

        const currentPaymentStatus = payment.status;
        // Once a payment leaves PENDING (SUCCESS, FAILED, REFUNDED), treat subsequent IPNs as already confirmed (RspCode 02).
        const isDuplicate = currentPaymentStatus !== PaymentStatus.PENDING;
        if (isDuplicate) {
          return buildProcessedResult(payment.transactionRef, bookingId, {
            bookingStatus: booking.status,
            paymentStatus: currentPaymentStatus,
            duplicate: true,
            latePayment: false,
            ticketIssuePayload: null,
          });
        }

        const transactionArgs: WebhookTransactionArgs = {
          transaction,
          booking,
          payment,
          bookingId,
          gatewayTransId: args.gatewayTransId,
          responseCode: args.responseCode,
          transactionStatus: args.transactionStatus,
          rawCallback: args.rawCallback,
          ipAddress: args.ipAddress,
          now: args.now,
        };
        const isSuccess =
          args.responseCode === '00' &&
          (args.transactionStatus === null || args.transactionStatus === '00');
        if (isSuccess) {
          return this.applySuccessfulWebhook(transactionArgs);
        }
        return this.applyFailedWebhook(transactionArgs);
      },
    );
  }

  private async applySuccessfulWebhook(args: WebhookTransactionArgs): Promise<WebhookTxResult> {
    const {
      transaction,
      booking,
      payment,
      bookingId,
      gatewayTransId,
      responseCode,
      transactionStatus,
      rawCallback,
      ipAddress,
      now,
    } = args;
    const paymentId = toSafeId(payment.id);
    const transactionRef = payment.transactionRef;
    const previousPaymentStatus = payment.status;

    const updatedPayment = await paymentRepository.updateWhere(
      {
        status: PaymentStatus.SUCCESS,
        gatewayTransId,
        rawCallback,
        paidAt: now,
      },
      { id: paymentId },
      { transaction },
    );
    if (updatedPayment !== 1) {
      throw new Error(`Payment ${paymentId} could not be marked SUCCESS`);
    }

    await auditLogRepository.append(
      {
        userId: null,
        action: 'PAYMENT_SUCCESS',
        entityName: 'payments',
        entityId: paymentId,
        oldValues: { status: previousPaymentStatus },
        newValues: {
          status: PaymentStatus.SUCCESS,
          bookingId,
          transactionRef,
          gatewayTransId,
          amount: toVndNumber(booking.grandTotal),
          paidAt: now.toISOString(),
          responseCode,
          transactionStatus,
        },
        ipAddress,
      },
      { transaction },
    );

    let nextBookingStatus = booking.status;
    if (booking.status === BookingStatus.PENDING_PAYMENT) {
      nextBookingStatus = BookingStatus.PAID_PENDING_TICKET;
    } else if (booking.status === BookingStatus.EXPIRED) {
      nextBookingStatus = BookingStatus.LATE_PAYMENT;
    }

    let ticketIssuePayload: TicketIssueRequestedEvent | null = null;
    if (nextBookingStatus !== booking.status) {
      const updatedBooking = await bookingRepository.updateWhere(
        { status: nextBookingStatus },
        { id: bookingId, status: booking.status },
        { transaction },
      );
      if (updatedBooking !== 1) {
        throw new Error(`Booking ${bookingId} could not be transitioned to ${nextBookingStatus}`);
      }
      await auditLogRepository.append(
        {
          userId: null,
          action: 'BOOKING_STATUS_CHANGED',
          entityName: 'bookings',
          entityId: bookingId,
          oldValues: { status: booking.status },
          newValues: {
            status: nextBookingStatus,
            paymentId,
            transactionRef,
          },
          ipAddress,
        },
        { transaction },
      );
      if (nextBookingStatus === BookingStatus.PAID_PENDING_TICKET) {
        ticketIssuePayload = {
          bookingId,
          pnrCode: booking.bookingCode,
          paymentId,
          transactionRef,
          paidAt: now.toISOString(),
        };
      }
    } else {
      logger.warn(
        { bookingId, bookingStatus: booking.status, transactionRef },
        'VNPay success callback received for booking in a non-payable status',
      );
    }

    return buildProcessedResult(transactionRef, bookingId, {
      bookingStatus: nextBookingStatus,
      paymentStatus: PaymentStatus.SUCCESS,
      duplicate: false,
      latePayment: nextBookingStatus === BookingStatus.LATE_PAYMENT,
      ticketIssuePayload,
    });
  }

  private async applyFailedWebhook(args: WebhookTransactionArgs): Promise<WebhookTxResult> {
    const {
      transaction,
      booking,
      payment,
      bookingId,
      gatewayTransId,
      responseCode,
      transactionStatus,
      rawCallback,
      ipAddress,
    } = args;
    const paymentId = toSafeId(payment.id);
    const transactionRef = payment.transactionRef;
    const previousPaymentStatus = payment.status;

    const updatedPayment = await paymentRepository.updateWhere(
      {
        status: PaymentStatus.FAILED,
        gatewayTransId,
        rawCallback,
      },
      { id: paymentId },
      { transaction },
    );
    if (updatedPayment !== 1) {
      throw new Error(`Payment ${paymentId} could not be marked FAILED`);
    }
    await auditLogRepository.append(
      {
        userId: null,
        action: 'PAYMENT_FAILED',
        entityName: 'payments',
        entityId: paymentId,
        oldValues: { status: previousPaymentStatus },
        newValues: {
          status: PaymentStatus.FAILED,
          bookingId,
          transactionRef,
          gatewayTransId,
          responseCode,
          transactionStatus,
        },
        ipAddress,
      },
      { transaction },
    );

    return buildProcessedResult(transactionRef, bookingId, {
      bookingStatus: booking.status,
      paymentStatus: PaymentStatus.FAILED,
      duplicate: false,
      latePayment: false,
      ticketIssuePayload: null,
    });
  }

  private async assertIdempotencyMatches(
    payment: Payment,
    input: InitiatePaymentInput,
    transaction?: Transaction,
  ): Promise<void> {
    if (
      toSafeId(payment.bookingId) !== input.bookingId ||
      payment.paymentGateway !== input.paymentMethod
    ) {
      throw new AppError({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
    }
    const audits = await auditLogRepository.findByEntity('payments', toSafeId(payment.id), {
      transaction,
    });
    const initiated = audits.find((entry) => entry.action === 'PAYMENT_INITIATED');
    const storedFingerprint = initiated?.newValues?.requestFingerprint;
    if (typeof storedFingerprint === 'string') {
      if (storedFingerprint !== buildPaymentRequestFingerprint(input)) {
        throw new AppError({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
      }
      return;
    }
    const storedReturnUrl = initiated?.newValues?.returnUrl;
    if (typeof storedReturnUrl === 'string' && storedReturnUrl !== input.returnUrl) {
      throw new AppError({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
    }
  }

  private assertBookingPayable(booking: Booking, now: Date, locale: SupportedLocale): void {
    if (booking.status === BookingStatus.EXPIRED) {
      throw new AppError({ statusCode: 410, code: 'TTL_EXPIRED' });
    }
    if (booking.status !== BookingStatus.PENDING_PAYMENT) {
      throw buildInvalidBookingStateError(
        i18next.t('payment.errors.bookingNotPayable', { lng: locale }),
      );
    }
    const ttlExpiresAt = new Date(booking.ttlExpiresAt).getTime();
    if (!Number.isFinite(ttlExpiresAt) || ttlExpiresAt <= now.getTime()) {
      throw new AppError({ statusCode: 410, code: 'TTL_EXPIRED' });
    }
    if (!new Decimal(booking.grandTotal).gt(0)) {
      throw buildValidationError(
        'bookingId',
        i18next.t('payment.errors.invalidBookingAmount', { lng: locale }),
      );
    }
  }

  private async replayInitiation(
    payment: Payment,
    context: InitiatePaymentContext,
    now: Date,
  ): Promise<InitiatePaymentDataDto> {
    const booking = await bookingRepository.findById(toSafeId(payment.bookingId));
    if (!booking) {
      throw buildBookingNotFoundError(
        i18next.t('payment.errors.bookingNotFound', {
          lng: context.locale,
          bookingId: context.input.bookingId,
        }),
      );
    }
    await this.assertIdempotencyMatches(payment, context.input);
    if (payment.status === PaymentStatus.PENDING) {
      this.assertBookingPayable(booking, now, context.locale);
    }
    return this.toInitiatePaymentData(payment, booking, context, now);
  }

  private toInitiatePaymentData(
    payment: Payment,
    booking: Booking,
    context: InitiatePaymentContext,
    now: Date,
  ): InitiatePaymentDataDto {
    const paymentUrl =
      payment.status === PaymentStatus.PENDING
        ? this.buildPaymentUrl(payment, booking, context, now)
        : null;
    return {
      paymentId: toSafeId(payment.id),
      transactionRef: payment.transactionRef,
      bookingId: toSafeId(booking.id),
      pnrCode: booking.bookingCode,
      paymentMethod: payment.paymentGateway,
      amount: toVndNumber(payment.amount),
      currency: booking.currency || VNPAY_CURRENCY,
      status: toInitiateStatus(payment.status),
      paymentUrl,
      qrCodeData: null,
      qrImageUrl: null,
      ttlExpiresAt: toIsoDate(booking.ttlExpiresAt),
    };
  }

  private buildPaymentUrl(
    payment: Payment,
    booking: Booking,
    context: InitiatePaymentContext,
    now: Date,
  ): string {
    const bankCode = resolveVnpayBankCode(payment.paymentGateway);
    const createDate = toValidDate(payment.createdAt, now);
    const expireDate = new Date(booking.ttlExpiresAt);
    const amount = new Decimal(payment.amount).mul(100);
    if (!amount.isInteger() || amount.lte(0)) {
      throw new Error(`Invalid VNPay payment amount: ${String(payment.amount)}`);
    }

    const params: VnpayParams = {
      vnp_Version: VNPAY_VERSION,
      vnp_Command: VNPAY_COMMAND,
      vnp_TmnCode: this.vnpayConfig.tmnCode,
      vnp_Amount: amount.toFixed(0),
      vnp_CreateDate: formatVnpayDateTime(createDate),
      vnp_CurrCode: VNPAY_CURRENCY,
      vnp_ExpireDate: formatVnpayDateTime(expireDate),
      vnp_IpAddr: normalizeVnpayIpAddress(context.ipAddress),
      vnp_Locale: context.locale === 'en' ? 'en' : 'vn',
      vnp_OrderInfo: `Thanh toan ve ${booking.bookingCode}`,
      vnp_OrderType: VNPAY_ORDER_TYPE,
      vnp_ReturnUrl: context.input.returnUrl,
      vnp_TxnRef: payment.transactionRef,
    };
    if (bankCode) {
      params.vnp_BankCode = bankCode;
    }

    return buildVnpayPaymentUrl({
      baseUrl: this.vnpayConfig.paymentUrl,
      params,
      hashSecret: this.vnpayConfig.hashSecret,
    });
  }
}
