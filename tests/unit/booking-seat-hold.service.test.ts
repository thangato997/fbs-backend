import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redis } from '../../src/config/redis.js';
import {
  buildSeatHoldKey,
  SEAT_HOLD_TTL_SECONDS,
  SeatHoldService,
} from '../../src/modules/booking/booking-seat-hold.service.js';

vi.mock('../../src/config/redis.js', () => ({
  redis: {
    eval: vi.fn(),
  },
}));

const redisMock = vi.mocked(redis);

describe('SeatHoldService (seat_hold:{flightId}:{seatNumber})', () => {
  let service: SeatHoldService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new SeatHoldService();
  });

  it('atomically claims free seats via Lua script with a 30s TTL', async () => {
    redisMock.eval.mockResolvedValue(1);

    const keys = await service.claimSeats(
      [{ flightId: 10, seatNumber: '12B' }],
      'sess_1',
    );

    expect(keys).toEqual([buildSeatHoldKey(10, '12B')]);
    expect(redisMock.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("set", KEYS[1], ARGV[1], "EX", tonumber(ARGV[2]))'),
      1,
      'seat_hold:10:12B',
      'sess_1',
      String(SEAT_HOLD_TTL_SECONDS),
    );
  });

  it('refreshes a seat already held by the same session without marking it newly acquired', async () => {
    redisMock.eval.mockResolvedValue(2);

    const keys = await service.claimSeats([{ flightId: 10, seatNumber: '12B' }], 'sess_1');

    expect(keys).toEqual([]);
    expect(redisMock.eval).toHaveBeenCalledTimes(1);
  });

  it('rejects a seat held by another session with SEAT_ALREADY_LOCKED', async () => {
    redisMock.eval.mockResolvedValue(0);

    await expect(
      service.claimSeats([{ flightId: 10, seatNumber: '12B' }], 'sess_1'),
    ).rejects.toMatchObject({ statusCode: 409, code: 'SEAT_ALREADY_LOCKED' });
  });

  it('releases only newly acquired seats when a later seat is locked by someone else', async () => {
    redisMock.eval
      .mockResolvedValueOnce(2) // 12A already owned by sess_1 (refreshed)
      .mockResolvedValueOnce(1) // 12B newly acquired by sess_1
      .mockResolvedValueOnce(0) // 12C held by another session
      .mockResolvedValueOnce(1); // release 12B

    await expect(
      service.claimSeats(
        [
          { flightId: 10, seatNumber: '12A' },
          { flightId: 10, seatNumber: '12B' },
          { flightId: 10, seatNumber: '12C' },
        ],
        'sess_1',
      ),
    ).rejects.toMatchObject({ code: 'SEAT_ALREADY_LOCKED' });

    const releaseCalls = redisMock.eval.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].includes('redis.call("del", KEYS[1])'),
    );
    expect(releaseCalls).toHaveLength(1);
    expect(releaseCalls[0]).toEqual([
      expect.stringContaining('redis.call("del", KEYS[1])'),
      1,
      'seat_hold:10:12B',
      'sess_1',
    ]);
  });
});
