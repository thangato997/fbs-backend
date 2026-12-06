import { Redis } from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

export const redis = new Redis({
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD || undefined,
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 2000,
  retryStrategy: (times: number) => {
    if (times > 3) {
      return null;
    }
    return Math.min(times * 200, 1000);
  },
});

redis.on('error', (err: Error) => {
  logger.warn({ err }, 'Redis client error');
});

export async function closeRedis(): Promise<void> {
  if (redis.status === 'end' || redis.status === 'wait') {
    return;
  }
  await redis.quit();
  logger.info('Redis connection closed');
}
