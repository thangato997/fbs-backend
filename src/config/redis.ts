import { Redis } from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

export const redis = new Redis({
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD || undefined,
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  commandTimeout: 1500,
  retryStrategy: (times: number) => Math.min(times * 300, 3000),
});

redis.on('error', (err: Error) => {
  logger.warn({ err }, 'Redis client error');
});

export async function closeRedis(): Promise<void> {
  if (redis.status === 'end' || redis.status === 'wait') {
    return;
  }
  if (redis.status === 'ready') {
    await redis.quit();
  } else {
    redis.disconnect();
  }
  logger.info('Redis connection closed');
}
