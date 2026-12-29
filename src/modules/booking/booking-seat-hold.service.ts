import { redis } from '../../config/redis.js';
import { AppError } from '../common/apiResponse.js';

export const SEAT_HOLD_TTL_SECONDS = 30;

// Atomically acquires a free seat lock (returns 1), refreshes an existing lock owned by the
// same session (returns 2), or rejects when another session holds it (returns 0).
const CLAIM_OR_REFRESH_SEAT_HOLD_SCRIPT = `
local current = redis.call("get", KEYS[1])
if not current then
  redis.call("set", KEYS[1], ARGV[1], "EX", tonumber(ARGV[2]))
  return 1
elseif current == ARGV[1] then
  redis.call("expire", KEYS[1], tonumber(ARGV[2]))
  return 2
else
  return 0
end
`;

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
   * Atomically claims or refreshes every seat for `sessionId`. Returns only the keys newly
   * acquired by this call; on failure, those keys are released before the error is rethrown.
   */
  async claimSeats(seats: SeatHoldTarget[], sessionId: string): Promise<string[]> {
    const acquiredKeys: string[] = [];
    try {
      for (const seat of seats) {
        const key = buildSeatHoldKey(seat.flightId, seat.seatNumber);
        const result = Number(
          await redis.eval(
            CLAIM_OR_REFRESH_SEAT_HOLD_SCRIPT,
            1,
            key,
            sessionId,
            String(SEAT_HOLD_TTL_SECONDS),
          ),
        );
        if (result === 1) {
          acquiredKeys.push(key);
          continue;
        }
        if (result !== 2) {
          throw new AppError({ statusCode: 409, code: 'SEAT_ALREADY_LOCKED' });
        }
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
