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

export const MEMBER_COMPLETED_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.TICKETED,
  BookingStatus.EXCHANGED,
];

export const MEMBER_CANCELLED_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.CANCELLED,
  BookingStatus.EXPIRED,
  BookingStatus.REFUNDED,
  BookingStatus.LATE_PAYMENT,
];

export interface MemberBookingTabCounts {
  UPCOMING: number;
  COMPLETED: number;
  CANCELLED: number;
}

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

  async countMemberBookingTabs(userId: number, now: Date): Promise<MemberBookingTabCounts> {
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('Booking model is not bound to a Sequelize instance');
    }

    const rows = await sequelize.query<{
      upcoming: number | string | null;
      completed: number | string | null;
      cancelled: number | string | null;
    }>(
      `SELECT
         COALESCE(SUM(CASE
           WHEN b.status NOT IN (:cancelledStatuses)
             AND NOT (
               b.status IN (:completedStatuses)
               AND ld.last_departure IS NOT NULL
               AND ld.last_departure <= :now
             )
           THEN 1 ELSE 0 END), 0) AS upcoming,
         COALESCE(SUM(CASE
           WHEN b.status IN (:completedStatuses)
             AND ld.last_departure IS NOT NULL
             AND ld.last_departure <= :now
           THEN 1 ELSE 0 END), 0) AS completed,
         COALESCE(SUM(CASE
           WHEN b.status IN (:cancelledStatuses)
           THEN 1 ELSE 0 END), 0) AS cancelled
       FROM bookings AS b
       LEFT JOIN (
         SELECT bs.booking_id, MAX(f.departure_time) AS last_departure
         FROM booking_segments AS bs
         INNER JOIN flights AS f ON f.id = bs.flight_id
         GROUP BY bs.booking_id
       ) AS ld ON ld.booking_id = b.id
       WHERE b.user_id = :userId`,
      {
        replacements: {
          userId,
          now,
          completedStatuses: [...MEMBER_COMPLETED_BOOKING_STATUSES],
          cancelledStatuses: [...MEMBER_CANCELLED_BOOKING_STATUSES],
        },
        type: QueryTypes.SELECT,
      },
    );
    const row = rows[0];
    return {
      UPCOMING: Number(row?.upcoming ?? 0),
      COMPLETED: Number(row?.completed ?? 0),
      CANCELLED: Number(row?.cancelled ?? 0),
    };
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
