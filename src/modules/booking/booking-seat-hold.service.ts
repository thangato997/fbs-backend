import { redis } from '../../config/redis.js';
import { AppError } from '../common/apiResponse.js';

export const SEAT_HOLD_TTL_SECONDS = 30;

const RELEASE_SEAT_HOLD_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export interface SeatHoldTarget {
  flightId: number;
  seatNumber: string;
}

export function buildSeatHoldKey(flightId: number, seatNumber: string): string {
  return `seat_hold:${flightId}:${seatNumber}`;
}

export class SeatHoldService {
  /**
   * Claims every seat for `sessionId`. A seat already held by the same session is refreshed,
   * a seat held by another session raises SEAT_ALREADY_LOCKED. Returns the keys newly acquired
   * by this call; on failure, those keys are released before the error is rethrown.
   */
  async claimSeats(seats: SeatHoldTarget[], sessionId: string): Promise<string[]> {
    const acquiredKeys: string[] = [];
    try {
      for (const seat of seats) {
        const key = buildSeatHoldKey(seat.flightId, seat.seatNumber);
        const claimed = await redis.set(key, sessionId, 'EX', SEAT_HOLD_TTL_SECONDS, 'NX');
        if (claimed === 'OK') {
          acquiredKeys.push(key);
          continue;
        }
        const owner = await redis.get(key);
        if (owner !== sessionId) {
          throw new AppError({ statusCode: 409, code: 'SEAT_ALREADY_LOCKED' });
        }
        await redis.set(key, sessionId, 'EX', SEAT_HOLD_TTL_SECONDS);
      }
    } catch (error) {
      await this.releaseKeys(acquiredKeys, sessionId);
      throw error;
    }
    return acquiredKeys;
  }

  async releaseKeys(keys: string[], sessionId: string): Promise<void> {
    for (const key of keys) {
      await redis.eval(RELEASE_SEAT_HOLD_SCRIPT, 1, key, sessionId);
    }
  }
}

export const seatHoldService = new SeatHoldService();
