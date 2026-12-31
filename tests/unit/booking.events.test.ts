import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../src/config/logger.js';
import {
  drainBookingEvents,
  onTicketIssueRequested,
  publishTicketIssueRequested,
  type TicketIssueRequestedEvent,
} from '../../src/modules/booking/booking.events.js';

const SAMPLE_EVENT: TicketIssueRequestedEvent = {
  bookingId: 90012,
  pnrCode: 'VX8K9P',
  paymentId: 88001,
  transactionRef: 'VX8K9PTESTREF000000000001',
  paidAt: '2027-02-20T00:00:00.000Z',
};

describe('booking.events (BE-12)', () => {
  const unsubscribers: Array<() => void> = [];

  afterEach(async () => {
    for (const unsubscribe of unsubscribers.splice(0)) {
      unsubscribe();
    }
    await drainBookingEvents();
    vi.restoreAllMocks();
  });

  it('logs a warning and returns false when no listeners are registered', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(publishTicketIssueRequested(SAMPLE_EVENT)).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('catches async listener rejections and sync throws without unhandled rejections', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const completed: string[] = [];

    unsubscribers.push(
      onTicketIssueRequested(() => {
        throw new Error('sync boom');
      }),
    );
    unsubscribers.push(
      onTicketIssueRequested(async () => {
        await Promise.resolve();
        throw new Error('async boom');
      }),
    );
    unsubscribers.push(
      onTicketIssueRequested(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        completed.push('ok');
      }),
    );

    expect(publishTicketIssueRequested(SAMPLE_EVENT)).toBe(true);
    await drainBookingEvents();

    expect(completed).toEqual(['ok']);
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });
});
