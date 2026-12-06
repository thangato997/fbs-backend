import { Payment, RefundExchangeRequest } from '../models/index.js';
import { BaseRepository, type QueryOptions } from './BaseRepository.js';

export class PaymentRepository extends BaseRepository<Payment> {
  constructor() {
    super(Payment);
  }

  async findByTransactionRef(
    transactionRef: string,
    options?: QueryOptions,
  ): Promise<Payment | null> {
    return this.findOne({ transactionRef }, options);
  }

  async findByIdempotencyKey(
    idempotencyKey: string,
    options?: QueryOptions,
  ): Promise<Payment | null> {
    return this.findOne({ idempotencyKey }, options);
  }
}

export class RefundExchangeRequestRepository extends BaseRepository<RefundExchangeRequest> {
  constructor() {
    super(RefundExchangeRequest);
  }

  async findByBookingId(
    bookingId: number,
    options?: QueryOptions,
  ): Promise<RefundExchangeRequest[]> {
    return this.findAll({
      where: { bookingId },
      order: [['createdAt', 'DESC']],
      ...options,
    });
  }
}

export const paymentRepository = new PaymentRepository();
export const refundExchangeRequestRepository = new RefundExchangeRequestRepository();
