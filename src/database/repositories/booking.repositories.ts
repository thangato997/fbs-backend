import { literal, Op, QueryTypes, where, type Transaction, type WhereOptions } from 'sequelize';
import { toSafeId } from '../dto.js';
import {
  AncillaryType,
  Booking,
  BookingAncillary,
  BookingPassenger,
  BookingSegment,
  BookingStatus,
  Promotion,
  Ticket,
} from '../models/index.js';
import { BaseRepository, type QueryOptions } from './BaseRepository.js';

const MEMBER_COMPLETED_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.TICKETED,
  BookingStatus.EXCHANGED,
];

const MEMBER_CANCELLED_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.CANCELLED,
  BookingStatus.EXPIRED,
  BookingStatus.REFUNDED,
  BookingStatus.LATE_PAYMENT,
];

export type MemberBookingTab = 'UPCOMING' | 'COMPLETED' | 'CANCELLED';

export interface MemberBookingTabCounts {
  UPCOMING: number;
  COMPLETED: number;
  CANCELLED: number;
}

export interface ExpiredBookingCandidate {
  id: number;
  ttlExpiresAt: Date;
}

function sqlStatusList(statuses: BookingStatus[]): string {
  return statuses.map((status) => `'${status.replace(/'/g, "''")}'`).join(', ');
}

function toSqlUtcDateTime(date: Date): string {
  return `'${date.toISOString().slice(0, 23).replace('T', ' ')}'`;
}

// Single source of truth for tab classification shared by the count and page queries.
// CANCELLED also groups expired/refunded/late-payment holds; COMPLETED requires a departed final segment.
function memberBookingTabSql(bookingAlias: string, nowSql: string): string {
  const completed = sqlStatusList(MEMBER_COMPLETED_BOOKING_STATUSES);
  const cancelled = sqlStatusList(MEMBER_CANCELLED_BOOKING_STATUSES);
  return `CASE
    WHEN ${bookingAlias}.status IN (${cancelled}) THEN 'CANCELLED'
    WHEN ${bookingAlias}.status IN (${completed})
      AND (
        SELECT MAX(f.departure_time)
        FROM booking_segments AS bs
        INNER JOIN flights AS f ON f.id = bs.flight_id
        WHERE bs.booking_id = ${bookingAlias}.id
      ) <= ${nowSql}
    THEN 'COMPLETED'
    ELSE 'UPCOMING'
  END`;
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

  async findByIdForUpdate(
    id: number,
    transaction: Transaction,
    options?: { skipLocked?: boolean },
  ): Promise<Booking | null> {
    if (options?.skipLocked) {
      const sequelize = this.model.sequelize;
      if (!sequelize) {
        throw new Error('Booking model is not bound to a Sequelize instance');
      }
      // Sequelize v6 MysqlDialect omits supports.skipLocked and silently strips skipLocked: true
      // from ORM queries; raw SQL guarantees MySQL 8.0 FOR UPDATE SKIP LOCKED (AGENTS.md §4).
      const rows = await sequelize.query<Booking>(
        `SELECT *
         FROM bookings
         WHERE id = :id
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        {
          replacements: { id },
          model: Booking,
          mapToModel: true,
          type: QueryTypes.SELECT,
          transaction,
        },
      );
      return rows[0] ?? null;
    }

    return this.findById(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  async findExpiredPendingForUpdate(
    now: Date,
    limit: number,
    transaction: Transaction,
    cursor?: ExpiredBookingCandidate,
  ): Promise<ExpiredBookingCandidate[]> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`Batch limit must be a positive integer, got: ${limit}`);
    }
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('Booking model is not bound to a Sequelize instance');
    }

    // Sequelize v6 MysqlDialect does not set supports.skipLocked, so findAll({ skipLocked: true })
    // silently emits plain FOR UPDATE. Explicit SQL enforces MySQL 8.0 FOR UPDATE SKIP LOCKED.
    // Compares against :now (UTC app clock, matching BE-10 ttlExpiresAt calculation) for parity
    // and deterministic tests; InnoDB appends PK `id` to idx_bookings_status_ttl so the keyset
    // cursor `(ttl_expires_at, id)` stays index-ordered and skips poison-pill rows.
    const cursorClause = cursor
      ? 'AND (ttl_expires_at, id) > (:cursorTtl, :cursorId)'
      : '';
    const rows = await sequelize.query<{ id: number | string; ttl_expires_at: Date | string }>(
      `SELECT id, ttl_expires_at
       FROM bookings
       WHERE status = :status
         AND ttl_expires_at < :now
         ${cursorClause}
       ORDER BY ttl_expires_at ASC, id ASC
       LIMIT :limit
       FOR UPDATE SKIP LOCKED`,
      {
        replacements: {
          status: BookingStatus.PENDING_PAYMENT,
          now,
          limit,
          ...(cursor ? { cursorTtl: cursor.ttlExpiresAt, cursorId: cursor.id } : {}),
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return rows.map((row) => ({
      id: toSafeId(row.id),
      ttlExpiresAt:
        row.ttl_expires_at instanceof Date ? row.ttl_expires_at : new Date(row.ttl_expires_at),
    }));
  }

  async countMemberBookingTabs(userId: number, now: Date): Promise<MemberBookingTabCounts> {
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('Booking model is not bound to a Sequelize instance');
    }

    const rows = await sequelize.query<{ tab: MemberBookingTab; total: number | string }>(
      `SELECT classified.tab AS tab, COUNT(*) AS total
       FROM (
         SELECT ${memberBookingTabSql('b', ':now')} AS tab
         FROM bookings AS b
         WHERE b.user_id = :userId
       ) AS classified
       GROUP BY classified.tab`,
      {
        replacements: {
          userId,
          now,
        },
        type: QueryTypes.SELECT,
      },
    );
    const counts: MemberBookingTabCounts = {
      UPCOMING: 0,
      COMPLETED: 0,
      CANCELLED: 0,
    };
    for (const row of rows) {
      counts[row.tab] = Number(row.total);
    }
    return counts;
  }

  buildMemberBookingTabWhere(
    userId: number,
    tab: MemberBookingTab,
    now: Date,
  ): WhereOptions {
    return {
      userId,
      [Op.and]: [where(literal(memberBookingTabSql('Booking', toSqlUtcDateTime(now))), tab)],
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

const ACTIVE_INFANT_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.PENDING_PAYMENT,
  BookingStatus.PAID_PENDING_TICKET,
  BookingStatus.TICKETED,
  BookingStatus.TICKETING_FAILED,
  BookingStatus.SCHEDULE_CHANGED,
  BookingStatus.CHANGE_REQUESTED,
  BookingStatus.EXCHANGED,
  BookingStatus.REFUND_REQUESTED,
];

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

  async countActiveInfantsByFlight(
    flightId: number,
    transaction?: Transaction,
  ): Promise<number> {
    const sequelize = this.model.sequelize;
    if (!sequelize) {
      throw new Error('BookingPassenger model is not bound to a Sequelize instance');
    }
    const [row] = await sequelize.query<{ total: number | string }>(
      `SELECT COUNT(DISTINCT bp.id) AS total
       FROM booking_passengers AS bp
       INNER JOIN booking_segments AS bs ON bs.booking_id = bp.booking_id
       INNER JOIN bookings AS b ON b.id = bp.booking_id
       WHERE bs.flight_id = :flightId
         AND bp.passenger_type = 'INF'
         AND b.status IN (:statuses)`,
      {
        replacements: {
          flightId,
          statuses: ACTIVE_INFANT_BOOKING_STATUSES,
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return Number(row?.total ?? 0);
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

  async findSeatAncillariesByBookingSegmentIds(
    bookingSegmentIds: number[],
    options?: QueryOptions,
  ): Promise<BookingAncillary[]> {
    const uniqueIds = Array.from(new Set(bookingSegmentIds));
    if (uniqueIds.length === 0) {
      return [];
    }

    return this.findAll({
      ...options,
      where: {
        bookingSegmentId: { [Op.in]: uniqueIds },
        ancillaryType: AncillaryType.SEAT,
      },
      order: [['id', 'ASC']],
    });
  }
}

export const promotionRepository = new PromotionRepository();
export const bookingRepository = new BookingRepository();
export const bookingSegmentRepository = new BookingSegmentRepository();
export const bookingPassengerRepository = new BookingPassengerRepository();
export const ticketRepository = new TicketRepository();
export const bookingAncillaryRepository = new BookingAncillaryRepository();
