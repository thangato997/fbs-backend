import type { Transaction } from 'sequelize';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { redis } from '../../src/config/redis.js';
import {
  AncillaryType,
  BookingStatus,
  PassengerType,
  SeatStatus,
  auditLogRepository,
  bookingAncillaryRepository,
  bookingPassengerRepository,
  bookingRepository,
  bookingSegmentRepository,
  flightFareClassRepository,
  promotionRepository,
  seatInventoryRepository,
} from '../../src/database/index.js';
import { sequelize } from '../../src/database/sequelize.js';

const { scheduleMock, taskStopMock, taskDestroyMock } = vi.hoisted(() => {
  const stop = vi.fn();
  const destroy = vi.fn();
  return {
    taskStopMock: stop,
    taskDestroyMock: destroy,
    scheduleMock: vi.fn(),
  };
});

vi.mock('../../src/config/redis.js', () => ({
  redis: {
    set: vi.fn(),
    eval: vi.fn(),
  },
}));

vi.mock('node-cron', () => ({
  default: {
    schedule: scheduleMock,
  },
}));

import { BookingExpirationJob } from '../../src/modules/booking/booking-expiration.job.js';

const FIXED_NOW = new Date('2027-02-20T00:20:00.000Z');
const TRANSACTION = { LOCK: { UPDATE: 'UPDATE' } } as unknown as Transaction;
const LOCK_KEY = 'job_lock:booking_expiration';
const RELEASE_LOCK_LUA =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

const redisSetMock = vi.mocked(redis.set);
const redisEvalMock = vi.mocked(redis.eval);

function mockTransactions(): void {
  vi.spyOn(sequelize, 'transaction').mockImplementation((async (...args: unknown[]) => {
    const callback = args[args.length - 1] as (transaction: Transaction) => Promise<unknown>;
    return callback(TRANSACTION);
  }) as never);
}

function setupExpirationScenario(options: { promotionId?: number | null } = {}) {
  const booking = {
    id: 90012,
    bookingCode: 'ABC123',
    status: BookingStatus.PENDING_PAYMENT,
    ttlExpiresAt: new Date('2027-02-20T00:15:00.000Z'),
    promotionId: options.promotionId === undefined ? 77 : options.promotionId,
  };

  const segments = [
    { id: 11, bookingId: 90012, flightId: 20, fareClassId: 200, segmentOrder: 1 },
    { id: 12, bookingId: 90012, flightId: 10, fareClassId: 150, segmentOrder: 2 },
    { id: 13, bookingId: 90012, flightId: 10, fareClassId: 100, segmentOrder: 3 },
  ];

  const passengers = [
    { id: 1, passengerType: PassengerType.ADT },
    { id: 2, passengerType: PassengerType.CHD },
    { id: 3, passengerType: PassengerType.INF },
  ];

  const ancillaries = [
    {
      id: 501,
      bookingSegmentId: 13,
      ancillaryType: AncillaryType.SEAT,
      ancillaryCode: 'SEAT',
      amount: '0.00',
      details: { seatNumber: '12b' },
    },
    {
      id: 502,
      bookingSegmentId: 11,
      ancillaryType: AncillaryType.SEAT,
      ancillaryCode: 'SEAT',
      amount: '0.00',
      details: '{"seatNumber":"3a"}',
    },
    {
      id: 503,
      bookingSegmentId: 12,
      ancillaryType: AncillaryType.BAGGAGE,
      ancillaryCode: 'BAG_20KG',
      amount: '200000.00',
      details: { weightKg: 20 },
    },
  ];

  const seats = [
    { id: 82, flightId: 20, seatNumber: '3A', status: SeatStatus.LOCKED },
    { id: 41, flightId: 10, seatNumber: '12B', status: SeatStatus.LOCKED },
  ];

  vi.spyOn(bookingRepository, 'findExpiredPendingForUpdate')
    .mockResolvedValueOnce([booking as never])
    .mockResolvedValue([]);
  vi.spyOn(bookingRepository, 'findByIdForUpdate').mockResolvedValue(booking as never);
  vi.spyOn(bookingRepository, 'updateWhere').mockResolvedValue(1);
  vi.spyOn(bookingSegmentRepository, 'findByBookingId').mockResolvedValue(segments as never);
  vi.spyOn(bookingPassengerRepository, 'findByBookingId').mockResolvedValue(passengers as never);
  vi.spyOn(bookingAncillaryRepository, 'findSeatAncillariesByBookingSegmentIds').mockResolvedValue(
    ancillaries as never,
  );
  vi.spyOn(seatInventoryRepository, 'findByFlightSeatPairs').mockResolvedValue(seats as never);
  vi.spyOn(seatInventoryRepository, 'releaseLockedSeat').mockResolvedValue(true);
  vi.spyOn(flightFareClassRepository, 'incrementSeatsAvailable').mockResolvedValue(true);
  vi.spyOn(promotionRepository, 'decrementUsedCountAtomic').mockResolvedValue(true);
  vi.spyOn(auditLogRepository, 'append').mockResolvedValue({} as never);

  return { booking, segments, passengers, ancillaries, seats };
}

describe('BookingExpirationJob (BE-11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redisSetMock.mockReset();
    redisEvalMock.mockReset();
    taskStopMock.mockReset();
    taskStopMock.mockResolvedValue(undefined);
    taskDestroyMock.mockReset();
    taskDestroyMock.mockResolvedValue(undefined);
    scheduleMock.mockReset();
    scheduleMock.mockReturnValue({
      start: vi.fn(),
      stop: taskStopMock,
      destroy: taskDestroyMock,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips the cycle when another instance holds job_lock:booking_expiration', async () => {
    redisSetMock.mockResolvedValue(null);
    const transactionSpy = vi.spyOn(sequelize, 'transaction');
    const job = new BookingExpirationJob({ clock: () => FIXED_NOW });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: false, expiredCount: 0, failedCount: 0 });
    expect(redisSetMock).toHaveBeenCalledWith(
      LOCK_KEY,
      expect.any(String),
      'PX',
      55000,
      'NX',
    );
    expect(transactionSpy).not.toHaveBeenCalled();
    expect(redisEvalMock).not.toHaveBeenCalled();
  });

  it('expires an overdue booking in its own transaction, restores inventory, releases seats, updates promotion and audit, then releases the lock safely', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    setupExpirationScenario();
    const job = new BookingExpirationJob({ clock: () => FIXED_NOW });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: true, expiredCount: 1, failedCount: 0 });
    expect(bookingRepository.findByIdForUpdate).toHaveBeenCalledWith(90012, TRANSACTION, {
      skipLocked: true,
    });
    expect(bookingRepository.updateWhere).toHaveBeenCalledWith(
      { status: BookingStatus.EXPIRED },
      { id: 90012, status: BookingStatus.PENDING_PAYMENT },
      { transaction: TRANSACTION },
    );

    // ADT + CHD + INF: only ADT + CHD consume fare-class seats; INF does not.
    expect(vi.mocked(bookingSegmentRepository.findByBookingId)).toHaveBeenCalledWith(90012, {
      transaction: TRANSACTION,
    });
    expect(vi.mocked(flightFareClassRepository.incrementSeatsAvailable).mock.calls).toEqual([
      [100, 2, TRANSACTION],
      [150, 2, TRANSACTION],
      [200, 2, TRANSACTION],
    ]);

    expect(
      vi.mocked(bookingAncillaryRepository.findSeatAncillariesByBookingSegmentIds),
    ).toHaveBeenCalledWith([11, 12, 13], { transaction: TRANSACTION });
    expect(seatInventoryRepository.findByFlightSeatPairs).toHaveBeenCalledWith(
      [
        { flightId: 10, seatNumber: '12B' },
        { flightId: 20, seatNumber: '3A' },
      ],
      { transaction: TRANSACTION },
    );
    expect(vi.mocked(seatInventoryRepository.releaseLockedSeat).mock.calls).toEqual([
      [41, TRANSACTION],
      [82, TRANSACTION],
    ]);

    expect(promotionRepository.decrementUsedCountAtomic).toHaveBeenCalledWith(77, TRANSACTION);
    expect(auditLogRepository.append).toHaveBeenCalledWith(
      {
        userId: null,
        action: 'BOOKING_STATUS_CHANGED',
        entityName: 'bookings',
        entityId: 90012,
        oldValues: { status: BookingStatus.PENDING_PAYMENT },
        newValues: { status: BookingStatus.EXPIRED },
        ipAddress: null,
      },
      { transaction: TRANSACTION },
    );

    const token = redisSetMock.mock.calls[0]?.[1];
    expect(typeof token).toBe('string');
    expect(token).not.toBe('');
    expect(redisEvalMock).toHaveBeenCalledWith(RELEASE_LOCK_LUA, 1, LOCK_KEY, token);
  });

  it('skips a selected booking that was already paid before its row lock was acquired', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    const { booking } = setupExpirationScenario();
    vi.mocked(bookingRepository.findByIdForUpdate).mockResolvedValue({
      ...booking,
      status: BookingStatus.PAID_PENDING_TICKET,
    } as never);
    const job = new BookingExpirationJob({ clock: () => FIXED_NOW });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: true, expiredCount: 0, failedCount: 0 });
    expect(bookingRepository.updateWhere).not.toHaveBeenCalled();
    expect(flightFareClassRepository.incrementSeatsAvailable).not.toHaveBeenCalled();
    expect(seatInventoryRepository.releaseLockedSeat).not.toHaveBeenCalled();
    expect(promotionRepository.decrementUsedCountAtomic).not.toHaveBeenCalled();
    expect(auditLogRepository.append).not.toHaveBeenCalled();
    expect(redisEvalMock).toHaveBeenCalledTimes(1);
  });

  it('leaves seats that are no longer LOCKED untouched while releasing the remaining LOCKED seats', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    const { seats } = setupExpirationScenario();
    seats[1] = { ...seats[1]!, status: SeatStatus.BOOKED };
    const job = new BookingExpirationJob({ clock: () => FIXED_NOW });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: true, expiredCount: 1, failedCount: 0 });
    expect(vi.mocked(seatInventoryRepository.releaseLockedSeat).mock.calls).toEqual([
      [82, TRANSACTION],
    ]);
  });

  it('does not touch promotions when the expired booking has no promotion', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    setupExpirationScenario({ promotionId: null });
    const job = new BookingExpirationJob({ clock: () => FIXED_NOW });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: true, expiredCount: 1, failedCount: 0 });
    expect(promotionRepository.decrementUsedCountAtomic).not.toHaveBeenCalled();
  });

  it('rolls back a failed booking, counts the failure and still releases the Redis lock', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    setupExpirationScenario();
    vi.mocked(flightFareClassRepository.incrementSeatsAvailable).mockRejectedValueOnce(
      new Error('fare class update failed'),
    );
    const job = new BookingExpirationJob({ clock: () => FIXED_NOW });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: true, expiredCount: 0, failedCount: 1 });
    expect(auditLogRepository.append).not.toHaveBeenCalled();
    expect(redisEvalMock).toHaveBeenCalledTimes(1);
  });

  it('schedules one no-overlap 60-second cron and drains the active run on stop', async () => {
    const job = new BookingExpirationJob({ clock: () => FIXED_NOW });
    let finishRun: ((value: {
      lockAcquired: boolean;
      expiredCount: number;
      failedCount: number;
    }) => void) | undefined;
    const pendingRun = new Promise<{
      lockAcquired: boolean;
      expiredCount: number;
      failedCount: number;
    }>((resolve) => {
      finishRun = resolve;
    });
    const runSpy = vi.spyOn(job, 'runOnce').mockReturnValue(pendingRun);

    job.start();
    job.start();

    expect(scheduleMock).toHaveBeenCalledTimes(1);
    expect(scheduleMock).toHaveBeenCalledWith(
      '* * * * *',
      expect.any(Function),
      expect.objectContaining({ noOverlap: true }),
    );
    const scheduledCallback = scheduleMock.mock.calls[0]?.[1] as () => Promise<void>;
    const callbackPromise = scheduledCallback();
    expect(callbackPromise).toBeInstanceOf(Promise);
    expect(runSpy).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopPromise = job.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(taskStopMock).toHaveBeenCalledTimes(1);
    expect(taskDestroyMock).toHaveBeenCalledTimes(1);

    finishRun?.({ lockAcquired: true, expiredCount: 0, failedCount: 0 });
    await stopPromise;
    await callbackPromise;
    expect(stopped).toBe(true);
  });

  it('breaks cleanly without looping when a full batch makes no progress (e.g. rows skipped via SKIP LOCKED)', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    const findExpiredSpy = vi
      .spyOn(bookingRepository, 'findExpiredPendingForUpdate')
      .mockResolvedValue([{ id: 90012 } as never]);
    const findByIdSpy = vi
      .spyOn(bookingRepository, 'findByIdForUpdate')
      .mockResolvedValue(null);
    const job = new BookingExpirationJob({ batchSize: 1, clock: () => FIXED_NOW });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: true, expiredCount: 0, failedCount: 0 });
    expect(findExpiredSpy).toHaveBeenCalledTimes(1);
    expect(findByIdSpy).toHaveBeenCalledWith(90012, TRANSACTION, { skipLocked: true });
    expect(redisEvalMock).toHaveBeenCalledTimes(1);
  });

  it('stops processing remaining bookings in a batch when stop() is called during an active run', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    setupExpirationScenario();
    vi.spyOn(bookingRepository, 'findExpiredPendingForUpdate').mockResolvedValueOnce([
      { id: 90012 } as never,
      { id: 90013 } as never,
    ]);
    const job = new BookingExpirationJob({ batchSize: 2, clock: () => FIXED_NOW });
    let resolveFirstLockEntered: (() => void) | undefined;
    const firstLockEntered = new Promise<void>((resolve) => {
      resolveFirstLockEntered = resolve;
    });
    let resolveFirstLock: (() => void) | undefined;
    const firstLockGate = new Promise<void>((resolve) => {
      resolveFirstLock = resolve;
    });
    const findByIdSpy = vi
      .spyOn(bookingRepository, 'findByIdForUpdate')
      .mockImplementationOnce(async () => {
        resolveFirstLockEntered?.();
        await firstLockGate;
        return null;
      });

    job.start();
    const scheduledCallback = scheduleMock.mock.calls[0]?.[1] as () => Promise<void>;
    const runPromise = scheduledCallback();
    await firstLockEntered;

    const stopPromise = job.stop();
    resolveFirstLock?.();
    await stopPromise;
    await runPromise;

    expect(findByIdSpy).toHaveBeenCalledTimes(1);
    expect(findByIdSpy).toHaveBeenCalledWith(90012, TRANSACTION, { skipLocked: true });
  });

  it('stops processing further batches once the Redis lock TTL budget is exhausted', async () => {
    redisSetMock.mockResolvedValue('OK');
    redisEvalMock.mockResolvedValue(1);
    mockTransactions();
    setupExpirationScenario();
    const nowSpy = vi.spyOn(Date, 'now');
    // lockAcquiredAtMs = 1000, lockTtlMs = 1000 -> budget = 800ms
    nowSpy
      .mockReturnValueOnce(1000) // lockAcquiredAtMs
      .mockReturnValueOnce(1100) // while check before batch 1
      .mockReturnValueOnce(1100) // for-loop check before candidate 1
      .mockReturnValue(1900); // budget exceeded before batch 2

    const findExpiredSpy = vi
      .spyOn(bookingRepository, 'findExpiredPendingForUpdate')
      .mockResolvedValue([{ id: 90012 } as never]);
    const job = new BookingExpirationJob({
      batchSize: 1,
      lockTtlMs: 1000,
      clock: () => FIXED_NOW,
    });

    const result = await job.runOnce();

    expect(result).toEqual({ lockAcquired: true, expiredCount: 1, failedCount: 0 });
    expect(findExpiredSpy).toHaveBeenCalledTimes(1);
    expect(redisEvalMock).toHaveBeenCalledTimes(1);
  });

  it('validates constructor batchSize and lockTtlMs options', () => {
    expect(() => new BookingExpirationJob({ batchSize: 0 })).toThrow(RangeError);
    expect(() => new BookingExpirationJob({ lockTtlMs: 0 })).toThrow(RangeError);
  });
});
