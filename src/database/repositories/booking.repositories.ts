import { Op, QueryTypes, type Transaction } from 'sequelize';
import {
  Booking,
  BookingAncillary,
  BookingPassenger,
  BookingSegment,
  BookingStatus,
  Promotion,
  Ticket,
} from '../models/index.js';
import { BaseRepository, type QueryOptions } from './BaseRepository.js';

export class PromotionRepository extends BaseRepository<Promotion> {
  constructor() {
    super(Promotion);
  }

  async findByCode(code: string, options?: QueryOptions): Promise<Promotion | null> {
    return this.findOne({ code }, options);
  }

  /**
   * Atomically increments `used_count` within a booking transaction (AGENTS.md §4).
   * Returns true iff the promotion is active, within validity dates, and below `usage_limit`.
   */
  async incrementUsedCountAtomic(
    promotionId: number,
    transaction: Transaction,
  ): Promise<boolean> {
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('Promotion model is not bound to a Sequelize instance');
    }

    const [, metadata] = await sequelize.query(
      `UPDATE promotions
       SET used_count = used_count + 1
       WHERE id = :id
         AND is_active = 1
         AND used_count < usage_limit
         AND start_date <= UTC_TIMESTAMP(3)
         AND end_date >= UTC_TIMESTAMP(3)`,
      {
        replacements: { id: promotionId },
        type: QueryTypes.UPDATE,
        transaction,
      },
    );
    return Number(metadata) === 1;
  }

  /**
   * Atomically decrements `used_count` on booking EXPIRED/CANCELLED (AGENTS.md §4).
   */
  async decrementUsedCountAtomic(
    promotionId: number,
    transaction: Transaction,
  ): Promise<boolean> {
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('Promotion model is not bound to a Sequelize instance');
    }

    const [, metadata] = await sequelize.query(
      `UPDATE promotions
       SET used_count = GREATEST(0, used_count - 1)
       WHERE id = :id`,
      {
        replacements: { id: promotionId },
        type: QueryTypes.UPDATE,
        transaction,
      },
    );
    return Number(metadata) === 1;
  }
}

export class BookingRepository extends BaseRepository<Booking> {
  constructor() {
    super(Booking);
  }

  async findByBookingCode(bookingCode: string, options?: QueryOptions): Promise<Booking | null> {
    return this.findOne({ bookingCode }, options);
  }

  async findByIdempotencyKey(
    idempotencyKey: string,
    options?: QueryOptions,
  ): Promise<Booking | null> {
    return this.findOne({ idempotencyKey }, options);
  }

  async findByIdForUpdate(id: number, transaction: Transaction): Promise<Booking | null> {
    return this.findById(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  async findExpiredPendingForUpdate(
    now: Date,
    limit: number,
    transaction: Transaction,
  ): Promise<Booking[]> {
    return this.findAll({
      where: {
        status: BookingStatus.PENDING_PAYMENT,
        ttlExpiresAt: { [Op.lt]: now },
      },
      order: [['ttlExpiresAt', 'ASC']],
      limit,
      transaction,
      lock: transaction.LOCK.UPDATE,
      skipLocked: true,
    });
  }
}

export class BookingSegmentRepository extends BaseRepository<BookingSegment> {
  constructor() {
    super(BookingSegment);
  }

  async findByBookingId(bookingId: number, options?: QueryOptions): Promise<BookingSegment[]> {
    return this.findAll({
      ...options,
      where: { bookingId },
      order: [['segmentOrder', 'ASC']],
    });
  }
}

export class BookingPassengerRepository extends BaseRepository<BookingPassenger> {
  constructor() {
    super(BookingPassenger);
  }

  async findByBookingId(bookingId: number, options?: QueryOptions): Promise<BookingPassenger[]> {
    return this.findAll({
      ...options,
      where: { bookingId },
      order: [['id', 'ASC']],
    });
  }
}

export class TicketRepository extends BaseRepository<Ticket> {
  constructor() {
    super(Ticket);
  }

  async findByTicketNumber(ticketNumber: string, options?: QueryOptions): Promise<Ticket | null> {
    return this.findOne({ ticketNumber }, options);
  }
}

export class BookingAncillaryRepository extends BaseRepository<BookingAncillary> {
  constructor() {
    super(BookingAncillary);
  }
}

export const promotionRepository = new PromotionRepository();
export const bookingRepository = new BookingRepository();
export const bookingSegmentRepository = new BookingSegmentRepository();
export const bookingPassengerRepository = new BookingPassengerRepository();
export const ticketRepository = new TicketRepository();
export const bookingAncillaryRepository = new BookingAncillaryRepository();
