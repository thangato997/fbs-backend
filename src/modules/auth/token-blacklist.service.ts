import { redis } from '../../config/redis.js';
import { jwtService } from './jwt.service.js';

const ACCESS_TOKEN_BLACKLIST_PREFIX = 'jwt_blacklist:';

export class TokenBlacklistService {
  getKey(accessToken: string): string {
    return `${ACCESS_TOKEN_BLACKLIST_PREFIX}${jwtService.hashToken(accessToken)}`;
  }

  async blacklist(accessToken: string, expiresAtEpochSeconds?: number): Promise<void> {
    if (typeof expiresAtEpochSeconds !== 'number' || !Number.isFinite(expiresAtEpochSeconds)) {
      throw new Error('Access token expiry is required to blacklist the token.');
    }

    const ttlRemainingSeconds = expiresAtEpochSeconds - Date.now() / 1000;
    if (ttlRemainingSeconds <= 0) {
      return;
    }

    const ttlSeconds = Math.ceil(ttlRemainingSeconds);
    await redis.set(this.getKey(accessToken), '1', 'EX', ttlSeconds);
  }

  async isBlacklisted(accessToken: string): Promise<boolean> {
    const value = await redis.get(this.getKey(accessToken));
    return value !== null;
  }
}

export const tokenBlacklistService = new TokenBlacklistService();
