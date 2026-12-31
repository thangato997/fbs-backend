import { EventEmitter } from 'node:events';
import { logger } from '../../config/logger.js';

export const BOOKING_EVENT_TICKET_ISSUE_REQUESTED = 'booking.ticket.issue.requested' as const;

export interface TicketIssueRequestedEvent {
  bookingId: number;
  pnrCode: string;
  paymentId: number;
  transactionRef: string;
  paidAt: string;
}

export const bookingEventEmitter = new EventEmitter();

export type TicketIssueRequestedListener = (
  event: TicketIssueRequestedEvent,
) => void | Promise<void>;

const inFlightTicketIssueTasks = new Set<Promise<void>>();

export function onTicketIssueRequested(listener: TicketIssueRequestedListener): () => void {
  bookingEventEmitter.on(BOOKING_EVENT_TICKET_ISSUE_REQUESTED, listener);
  return () => {
    bookingEventEmitter.off(BOOKING_EVENT_TICKET_ISSUE_REQUESTED, listener);
  };
}

export function publishTicketIssueRequested(event: TicketIssueRequestedEvent): boolean {
  const listeners = bookingEventEmitter.listeners(
    BOOKING_EVENT_TICKET_ISSUE_REQUESTED,
  ) as TicketIssueRequestedListener[];

  if (listeners.length === 0) {
    logger.warn(
      {
        bookingId: event.bookingId,
        transactionRef: event.transactionRef,
      },
      'No listeners registered for ticket issue requested event',
    );
    return false;
  }

  for (const listener of listeners) {
    const task = (async () => {
      try {
        await listener(event);
      } catch (error) {
        logger.error(
          {
            err: error,
            bookingId: event.bookingId,
            transactionRef: event.transactionRef,
          },
          'Ticket issue requested listener failed',
        );
      }
    })();

    inFlightTicketIssueTasks.add(task);
    void task.finally(() => {
      inFlightTicketIssueTasks.delete(task);
    });
  }

  return true;
}

export async function drainBookingEvents(): Promise<void> {
  while (inFlightTicketIssueTasks.size > 0) {
    await Promise.allSettled(Array.from(inFlightTicketIssueTasks));
  }
}
