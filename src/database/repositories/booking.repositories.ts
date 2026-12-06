import { Op, type Transaction } from 'sequelize';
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
      where: { bookingId },
      order: [['segmentOrder', 'ASC']],
      ...options,
    });
  }
}

export class BookingPassengerRepository extends BaseRepository<BookingPassenger> {
  constructor() {
    super(BookingPassenger);
  }

  async findByBookingId(bookingId: number, options?: QueryOptions): Promise<BookingPassenger[]> {
    return this.findAll({
      where: { bookingId },
      order: [['id', 'ASC']],
      ...options,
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
