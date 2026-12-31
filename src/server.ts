import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { closeRedis } from './config/redis.js';
import { closeDatabase } from './database/sequelize.js';
import { bookingExpirationJob } from './modules/booking/booking-expiration.job.js';
import { drainBookingEvents } from './modules/booking/booking.events.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV },
    `FBS Backend listening on http://localhost:${env.PORT}`,
  );
  bookingExpirationJob.start();
});

const SHUTDOWN_TIMEOUT_MS = 10_000;
let isShuttingDown = false;

async function cleanupResources(stopJobResult: Promise<unknown>): Promise<unknown[]> {
  const errors: unknown[] = [];
  const stopError = await stopJobResult;
  if (stopError !== null) {
    errors.push(stopError);
  }
  try {
    await drainBookingEvents();
  } catch (err) {
    errors.push(err);
  }
  try {
    await closeDatabase();
  } catch (err) {
    errors.push(err);
  }
  try {
    await closeRedis();
  } catch (err) {
    errors.push(err);
  }
  return errors;
}

function shutdown(signal: string): void {
  if (isShuttingDown) {
    logger.warn({ signal }, 'Shutdown already in progress, ignoring duplicate signal');
    return;
  }
  isShuttingDown = true;
  logger.info({ signal }, 'Received shutdown signal, closing HTTP server...');

  const forceExitTimer = setTimeout(() => {
    logger.error({ signal, timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'Graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  // Stop scheduling new ticks immediately so keep-alive draining cannot trigger another run.
  const stopJobResult = bookingExpirationJob.stop().then(
    () => null,
    (error: unknown) => error,
  );

  server.close(async (err) => {
    let exitCode = 0;
    if (err) {
      logger.error({ err }, 'Error while closing HTTP server');
      exitCode = 1;
    }
    const cleanupErrors = await cleanupResources(stopJobResult);
    clearTimeout(forceExitTimer);
    if (cleanupErrors.length > 0) {
      for (const closeErr of cleanupErrors) {
        logger.error({ err: closeErr }, 'Error during resource shutdown');
      }
      exitCode = 1;
    }
    if (exitCode === 0) {
      logger.info('HTTP server closed gracefully');
    }
    process.exit(exitCode);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
