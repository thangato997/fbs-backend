import { Sequelize } from 'sequelize';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { initModels } from './models/index.js';

const allowPublicKeyRetrieval =
  env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL ?? env.NODE_ENV !== 'production';

export const sequelize = new Sequelize(env.DB_NAME, env.DB_USER, env.DB_PASSWORD, {
  host: env.DB_HOST,
  port: env.DB_PORT,
  dialect: 'mysql',
  timezone: '+00:00',
  dialectOptions: {
    decimalNumbers: false,
    dateStrings: false,
    ...(allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}),
  },
  define: {
    charset: 'utf8mb4',
    collate: 'utf8mb4_unicode_ci',
  },
  pool: {
    max: 10,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
  logging: env.NODE_ENV === 'development' ? (sql: string) => logger.debug(sql) : false,
});

initModels(sequelize);

export async function initDatabase(): Promise<void> {
  await sequelize.authenticate();
  logger.info({ host: env.DB_HOST, port: env.DB_PORT, db: env.DB_NAME }, 'MySQL connection established');
}

export async function closeDatabase(): Promise<void> {
  await sequelize.close();
  logger.info('MySQL connection closed');
}
