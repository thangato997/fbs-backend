import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { closeRedis } from './config/redis.js';
import { closeDatabase } from './database/sequelize.js';
import { bookingExpirationJob } from './modules/booking/booking-expiration.job.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV },
    `FBS Backend listening on http://localhost:${env.PORT}`,
  );
  bookingExpirationJob.start();
});

let isShuttingDown = false;

function shutdown(signal: string): void {
  if (isShuttingDown) {
    logger.warn({ signal }, 'Shutdown already in progress, ignoring duplicate signal');
    return;
  }
  isShuttingDown = true;
  logger.info({ signal }, 'Received shutdown signal, closing HTTP server...');
  server.close(async (err) => {
    if (err) {
      logger.error({ err }, 'Error while closing HTTP server');
      process.exit(1);
    }
    try {
      await bookingExpirationJob.stop();
      await closeDatabase();
      await closeRedis();
    } catch (closeErr) {
      logger.error({ err: closeErr }, 'Error during resource shutdown');
      process.exit(1);
    }
    logger.info('HTTP server closed gracefully');
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
