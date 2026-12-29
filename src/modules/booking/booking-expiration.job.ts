import { randomUUID } from 'node:crypto';
import cron, { type ScheduledTask } from 'node-cron';
import { Transaction } from 'sequelize';
import { logger } from '../../config/logger.js';
import { redis } from '../../config/redis.js';
import {
  AncillaryType,
  auditLogRepository,
  bookingAncillaryRepository,
  bookingPassengerRepository,
  bookingRepository,
  bookingSegmentRepository,
  BookingStatus,
  type BookingSegment,
  flightFareClassRepository,
  PassengerType,
  promotionRepository,
  seatInventoryRepository,
  SeatStatus,
  toSafeId,
} from '../../database/index.js';
import { sequelize } from '../../database/sequelize.js';
import type { Clock } from '../flight/flight-common.js';

export const BOOKING_EXPIRATION_CRON = '* * * * *';
export const BOOKING_EXPIRATION_LOCK_KEY = 'job_lock:booking_expiration';
export const BOOKING_EXPIRATION_LOCK_TTL_MS = 55_000;
export const BOOKING_EXPIRATION_BATCH_SIZE = 100;
const LOCK_BUDGET_RATIO = 0.8;

const RELEASE_LOCK_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

export interface BookingExpirationRunResult {
  lockAcquired: boolean;
  expiredCount: number;
  failedCount: number;
}

export interface BookingExpirationJobOptions {
  schedule?: string;
  batchSize?: number;
  lockTtlMs?: number;
  clock?: Clock;
}

interface FlightSeatPair {
  flightId: number;
  seatNumber: string;
}

function extractSeatNumber(details: unknown): string | null {
  let parsed = details;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const seatNumber = (parsed as Record<string, unknown>).seatNumber;
  if (typeof seatNumber !== 'string') {
    return null;
  }
  const normalized = seatNumber.trim().toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

export class BookingExpirationJob {
  private readonly scheduleExpression: string;
  private readonly batchSize: number;
  private readonly lockTtlMs: number;
  private readonly clock: Clock;
  private task: ScheduledTask | null = null;
  private inFlight: Promise<void> | null = null;
  private stopping = false;

  constructor(options: BookingExpirationJobOptions = {}) {
    this.scheduleExpression = options.schedule ?? BOOKING_EXPIRATION_CRON;
    this.batchSize = options.batchSize ?? BOOKING_EXPIRATION_BATCH_SIZE;
    this.lockTtlMs = options.lockTtlMs ?? BOOKING_EXPIRATION_LOCK_TTL_MS;
    this.clock = options.clock ?? (() => new Date());

    if (!Number.isInteger(this.batchSize) || this.batchSize < 1) {
      throw new RangeError(`batchSize must be a positive integer, got: ${this.batchSize}`);
    }
    if (!Number.isInteger(this.lockTtlMs) || this.lockTtlMs < 1) {
      throw new RangeError(`lockTtlMs must be a positive integer, got: ${this.lockTtlMs}`);
    }
  }

  start(): void {
    if (this.task) {
      return;
    }
    this.stopping = false;
    this.task = cron.schedule(
      this.scheduleExpression,
      () => this.triggerScheduledRun(),
      {
        name: 'booking-expiration',
        noOverlap: true,
      },
    );
    logger.info({ schedule: this.scheduleExpression }, 'Booking expiration scheduler started');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const task = this.task;
    this.task = null;
    try {
      if (task) {
        await task.stop();
        if (typeof task.destroy === 'function') {
          await task.destroy();
        }
        logger.info('Booking expiration scheduler stopped');
      }
      if (this.inFlight) {
        await this.inFlight;
      }
    } finally {
      this.stopping = false;
    }
  }

  async runOnce(): Promise<BookingExpirationRunResult> {
    const lockToken = randomUUID();
    try {
      const lockResult = await redis.set(
        BOOKING_EXPIRATION_LOCK_KEY,
        lockToken,
        'PX',
        this.lockTtlMs,
        'NX',
      );
      if (lockResult !== 'OK') {
        logger.debug(
          { lockKey: BOOKING_EXPIRATION_LOCK_KEY },
          'Booking expiration job skipped: lock held by another instance',
        );
        return { lockAcquired: false, expiredCount: 0, failedCount: 0 };
      }
    } catch (error) {
      logger.warn(
        { err: error, lockKey: BOOKING_EXPIRATION_LOCK_KEY },
        'Failed to acquire booking expiration job lock',
      );
      return { lockAcquired: false, expiredCount: 0, failedCount: 0 };
    }

    const lockAcquiredAtMs = Date.now();
    try {
      return await this.expireOverdueBookings(this.clock(), lockAcquiredAtMs);
    } finally {
      try {
        await redis.eval(RELEASE_LOCK_SCRIPT, 1, BOOKING_EXPIRATION_LOCK_KEY, lockToken);
      } catch (error) {
        logger.warn(
          { err: error, lockKey: BOOKING_EXPIRATION_LOCK_KEY },
          'Failed to release booking expiration job lock',
        );
      }
    }
  }

  private triggerScheduledRun(): Promise<void> {
    if (this.inFlight || this.stopping) {
      return this.inFlight ?? Promise.resolve();
    }
    const run = this.runOnce()
      .then((result) => {
        if (result.expiredCount > 0 || result.failedCount > 0) {
          logger.info(result, 'Booking expiration scheduled run finished');
        }
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, 'Booking expiration scheduled run failed');
      })
      .finally(() => {
        if (this.inFlight === run) {
          this.inFlight = null;
        }
      });
    this.inFlight = run;
    return run;
  }

  private isLockBudgetExceeded(lockAcquiredAtMs: number): boolean {
    const maxRunDurationMs = Math.max(1, Math.floor(this.lockTtlMs * LOCK_BUDGET_RATIO));
    return Date.now() - lockAcquiredAtMs >= maxRunDurationMs;
  }

  private async expireOverdueBookings(
    now: Date,
    lockAcquiredAtMs: number,
  ): Promise<BookingExpirationRunResult> {
    let expiredCount = 0;
    let failedCount = 0;
    const seenBookingIds = new Set<number>();

    while (!this.stopping && !this.isLockBudgetExceeded(lockAcquiredAtMs)) {
      const candidates = await sequelize.transaction(
        { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
        (transaction) => bookingRepository.findExpiredPendingForUpdate(now, this.batchSize, transaction),
      );
      if (candidates.length === 0) {
        break;
      }

      let batchHadFailure = false;
      let batchExpiredCount = 0;
      let newCandidatesInBatch = 0;

      for (const candidate of candidates) {
        if (this.stopping || this.isLockBudgetExceeded(lockAcquiredAtMs)) {
          break;
        }
        const bookingId = toSafeId(candidate.id);
        if (seenBookingIds.has(bookingId)) {
          continue;
        }
        seenBookingIds.add(bookingId);
        newCandidatesInBatch += 1;

        try {
          const expired = await this.expireBooking(bookingId, now);
          if (expired) {
            expiredCount += 1;
            batchExpiredCount += 1;
          }
        } catch (error) {
          failedCount += 1;
          batchHadFailure = true;
          logger.error({ err: error, bookingId }, 'Failed to expire overdue booking');
        }
      }

      if (
        batchHadFailure ||
        batchExpiredCount === 0 ||
        newCandidatesInBatch === 0 ||
        candidates.length < this.batchSize
      ) {
        break;
      }
    }

    if (!this.stopping && this.isLockBudgetExceeded(lockAcquiredAtMs)) {
      logger.warn(
        { expiredCount, failedCount, lockTtlMs: this.lockTtlMs },
        'Booking expiration cycle paused after reaching lock TTL budget; remaining bookings deferred to next run',
      );
    }

    if (expiredCount > 0 || failedCount > 0) {
      logger.info({ expiredCount, failedCount }, 'Booking expiration cycle finished');
    }
    return { lockAcquired: true, expiredCount, failedCount };
  }

  private async expireBooking(bookingId: number, now: Date): Promise<boolean> {
    return sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (transaction) => {
        const booking = await bookingRepository.findByIdForUpdate(bookingId, transaction, {
          skipLocked: true,
        });
        if (!booking || booking.status !== BookingStatus.PENDING_PAYMENT) {
          return false;
        }
        const ttlExpiresAt = new Date(booking.ttlExpiresAt).getTime();
        if (!Number.isFinite(ttlExpiresAt) || ttlExpiresAt >= now.getTime()) {
          return false;
        }

        const segments = await bookingSegmentRepository.findByBookingId(bookingId, { transaction });
        const passengers = await bookingPassengerRepository.findByBookingId(bookingId, {
          transaction,
        });
        const seatsRequired = passengers.filter(
          (passenger) => passenger.passengerType !== PassengerType.INF,
        ).length;

        const updated = await bookingRepository.updateWhere(
          { status: BookingStatus.EXPIRED },
          { id: bookingId, status: BookingStatus.PENDING_PAYMENT },
          { transaction },
        );
        if (updated !== 1) {
          throw new Error(`Booking ${bookingId} could not be transitioned to EXPIRED`);
        }

        if (seatsRequired > 0) {
          const orderedSegments = [...segments].sort((left, right) => {
            const flightDiff = toSafeId(left.flightId) - toSafeId(right.flightId);
            return flightDiff !== 0
              ? flightDiff
              : toSafeId(left.fareClassId) - toSafeId(right.fareClassId);
          });
          for (const segment of orderedSegments) {
            const restored = await flightFareClassRepository.incrementSeatsAvailable(
              toSafeId(segment.fareClassId),
              seatsRequired,
              transaction,
            );
            if (!restored) {
              throw new Error(
                `Flight fare class ${String(segment.fareClassId)} not found while expiring booking ${bookingId}`,
              );
            }
          }
        }

        await this.releaseSeatsForBooking(segments, transaction);

        if (booking.promotionId !== null && booking.promotionId !== undefined) {
          const decremented = await promotionRepository.decrementUsedCountAtomic(
            toSafeId(booking.promotionId),
            transaction,
          );
          if (!decremented) {
            logger.warn(
              { bookingId, promotionId: booking.promotionId },
              'Promotion not found or used_count already zero while expiring booking',
            );
          }
        }

        await auditLogRepository.append(
          {
            userId: null,
            action: 'BOOKING_STATUS_CHANGED',
            entityName: 'bookings',
            entityId: bookingId,
            oldValues: { status: BookingStatus.PENDING_PAYMENT },
            newValues: { status: BookingStatus.EXPIRED },
            ipAddress: null,
          },
          { transaction },
        );

        return true;
      },
    );
  }

  private async releaseSeatsForBooking(
    segments: BookingSegment[],
    transaction: Transaction,
  ): Promise<void> {
    if (segments.length === 0) {
      return;
    }

    const flightBySegmentId = new Map<number, number>();
    for (const segment of segments) {
      flightBySegmentId.set(toSafeId(segment.id), toSafeId(segment.flightId));
    }
    const segmentIds = Array.from(flightBySegmentId.keys()).sort((left, right) => left - right);

    const ancillaries =
      await bookingAncillaryRepository.findSeatAncillariesByBookingSegmentIds(segmentIds, {
        transaction,
      });
    const targetsByKey = new Map<string, FlightSeatPair>();
    for (const ancillary of ancillaries) {
      if (ancillary.ancillaryType !== AncillaryType.SEAT) {
        continue;
      }
      const flightId = flightBySegmentId.get(toSafeId(ancillary.bookingSegmentId));
      const seatNumber = extractSeatNumber(ancillary.details);
      if (flightId === undefined || !seatNumber) {
        logger.warn(
          { ancillaryId: ancillary.id, bookingSegmentId: ancillary.bookingSegmentId },
          'Skipping SEAT ancillary with invalid seat mapping',
        );
        continue;
      }
      targetsByKey.set(`${flightId}:${seatNumber}`, { flightId, seatNumber });
    }
    if (targetsByKey.size === 0) {
      return;
    }

    const pairs = Array.from(targetsByKey.values()).sort(
      (left, right) =>
        left.flightId - right.flightId || left.seatNumber.localeCompare(right.seatNumber),
    );
    const seats = await seatInventoryRepository.findByFlightSeatPairs(pairs, { transaction });
    const orderedSeats = [...seats].sort((left, right) => toSafeId(left.id) - toSafeId(right.id));
    const foundKeys = new Set<string>();
    for (const seat of orderedSeats) {
      foundKeys.add(`${toSafeId(seat.flightId)}:${seat.seatNumber.trim().toUpperCase()}`);
      if (seat.status !== SeatStatus.LOCKED) {
        logger.warn(
          { seatInventoryId: seat.id, status: seat.status },
          'Skipping seat release because seat is not LOCKED',
        );
        continue;
      }
      const released = await seatInventoryRepository.releaseLockedSeat(
        toSafeId(seat.id),
        transaction,
      );
      if (!released) {
        logger.warn(
          { seatInventoryId: seat.id },
          'Seat was no longer LOCKED when releasing seat inventory',
        );
      }
    }
    for (const [key, pair] of targetsByKey) {
      if (!foundKeys.has(key)) {
        logger.warn(pair, 'Seat inventory row not found while expiring booking');
      }
    }
  }
}

export const bookingExpirationJob = new BookingExpirationJob();
