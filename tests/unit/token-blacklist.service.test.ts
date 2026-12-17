import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { redis } from '../../src/config/redis.js';
import {
  TokenBlacklistService,
  tokenBlacklistService,
} from '../../src/modules/auth/token-blacklist.service.js';

describe('TokenBlacklistService (BE-04-2)', () => {
  const accessToken = 'sample.access.token';

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('builds the jwt_blacklist key from SHA-256 of the raw access token', () => {
    const expectedHash = crypto.createHash('sha256').update(accessToken).digest('hex');

    expect(tokenBlacklistService.getKey(accessToken)).toBe(
      `jwt_blacklist:${expectedHash}`,
    );
  });

  it('writes the blacklist entry with TTL equal to exp minus now', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const setSpy = vi.spyOn(redis, 'set').mockResolvedValue('OK');
    const service = new TokenBlacklistService();

    await service.blacklist(accessToken, nowEpochSeconds + 125);

    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy).toHaveBeenCalledWith(
      service.getKey(accessToken),
      '1',
      'EX',
      125,
    );
  });

  it('does not write a blacklist entry when the token has no positive TTL left', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const setSpy = vi.spyOn(redis, 'set').mockResolvedValue('OK');
    const service = new TokenBlacklistService();

    await service.blacklist(accessToken, nowEpochSeconds);
    await service.blacklist(accessToken, nowEpochSeconds - 1);

    expect(setSpy).not.toHaveBeenCalled();
  });

  it('fails closed when expiry is missing or not finite instead of silently skipping blacklist', async () => {
    const setSpy = vi.spyOn(redis, 'set').mockResolvedValue('OK');
    const service = new TokenBlacklistService();

    await expect(service.blacklist(accessToken, undefined)).rejects.toThrow(
      'Access token expiry is required to blacklist the token.',
    );
    await expect(service.blacklist(accessToken, Number.NaN)).rejects.toThrow(
      'Access token expiry is required to blacklist the token.',
    );
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('rounds up a positive sub-second TTL so the token is never left unblacklisted', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.500Z'));
    const nowEpochSeconds = Math.floor(Date.now() / 1000);
    const setSpy = vi.spyOn(redis, 'set').mockResolvedValue('OK');
    const service = new TokenBlacklistService();

    await service.blacklist(accessToken, nowEpochSeconds + 1);

    expect(setSpy).toHaveBeenCalledWith(service.getKey(accessToken), '1', 'EX', 1);
  });

  it('detects only entries present in Redis', async () => {
    const getSpy = vi.spyOn(redis, 'get').mockResolvedValueOnce('1').mockResolvedValueOnce(null);

    await expect(tokenBlacklistService.isBlacklisted(accessToken)).resolves.toBe(true);
    await expect(tokenBlacklistService.isBlacklisted(accessToken)).resolves.toBe(false);
    expect(getSpy).toHaveBeenNthCalledWith(1, tokenBlacklistService.getKey(accessToken));
    expect(getSpy).toHaveBeenNthCalledWith(2, tokenBlacklistService.getKey(accessToken));
  });

  it('propagates Redis lookup errors instead of treating the token as allowed', async () => {
    vi.spyOn(redis, 'get').mockRejectedValue(new Error('redis unavailable'));

    await expect(tokenBlacklistService.isBlacklisted(accessToken)).rejects.toThrow(
      'redis unavailable',
    );
  });
});
