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

export type TicketIssueRequestedListener = (event: TicketIssueRequestedEvent) => void;

export function onTicketIssueRequested(listener: TicketIssueRequestedListener): () => void {
  bookingEventEmitter.on(BOOKING_EVENT_TICKET_ISSUE_REQUESTED, listener);
  return () => {
    bookingEventEmitter.off(BOOKING_EVENT_TICKET_ISSUE_REQUESTED, listener);
  };
}

export function publishTicketIssueRequested(event: TicketIssueRequestedEvent): boolean {
  try {
    return bookingEventEmitter.emit(BOOKING_EVENT_TICKET_ISSUE_REQUESTED, event);
  } catch (error) {
    logger.error(
      {
        err: error,
        bookingId: event.bookingId,
        transactionRef: event.transactionRef,
      },
      'Failed to publish ticket issue requested event',
    );
    return false;
  }
}
