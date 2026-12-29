import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redis } from '../../src/config/redis.js';
import {
  buildSeatHoldKey,
  SEAT_HOLD_TTL_SECONDS,
  SeatHoldService,
} from '../../src/modules/booking/booking-seat-hold.service.js';

vi.mock('../../src/config/redis.js', () => ({
  redis: {
    set: vi.fn(),
    get: vi.fn(),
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

  it('claims free seats with NX and a 30s TTL', async () => {
    redisMock.set.mockResolvedValue('OK');

    const keys = await service.claimSeats(
      [{ flightId: 10, seatNumber: '12B' }],
      'sess_1',
    );

    expect(keys).toEqual([buildSeatHoldKey(10, '12B')]);
    expect(redisMock.set).toHaveBeenCalledWith(
      'seat_hold:10:12B',
      'sess_1',
      'EX',
      SEAT_HOLD_TTL_SECONDS,
      'NX',
    );
  });

  it('lets the same session keep a seat it already holds', async () => {
    redisMock.set.mockResolvedValueOnce(null).mockResolvedValueOnce('OK');
    redisMock.get.mockResolvedValue('sess_1');

    const keys = await service.claimSeats([{ flightId: 10, seatNumber: '12B' }], 'sess_1');

    expect(keys).toEqual([]);
    expect(redisMock.eval).not.toHaveBeenCalled();
  });

  it('rejects a seat held by another session with SEAT_ALREADY_LOCKED', async () => {
    redisMock.set.mockResolvedValue(null);
    redisMock.get.mockResolvedValue('sess_other');

    await expect(
      service.claimSeats([{ flightId: 10, seatNumber: '12B' }], 'sess_1'),
    ).rejects.toMatchObject({ statusCode: 409, code: 'SEAT_ALREADY_LOCKED' });
  });

  it('releases seats it newly acquired when a later seat is locked by someone else', async () => {
    redisMock.set
      .mockResolvedValueOnce('OK')
      .mockResolvedValueOnce(null);
    redisMock.get.mockResolvedValue('sess_other');

    await expect(
      service.claimSeats(
        [
          { flightId: 10, seatNumber: '12A' },
          { flightId: 10, seatNumber: '12B' },
        ],
        'sess_1',
      ),
    ).rejects.toMatchObject({ code: 'SEAT_ALREADY_LOCKED' });

    expect(redisMock.eval).toHaveBeenCalledTimes(1);
    expect(redisMock.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("del", KEYS[1])'),
      1,
      'seat_hold:10:12A',
      'sess_1',
    );
  });
});
