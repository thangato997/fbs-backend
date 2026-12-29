const dotenv = require('dotenv');

dotenv.config({ quiet: true });

const isProduction = process.env.NODE_ENV === 'production';
const rawAllowPublicKeyRetrieval = process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL?.trim();
let allowPublicKeyRetrieval = !isProduction;
if (rawAllowPublicKeyRetrieval) {
  if (rawAllowPublicKeyRetrieval === 'true') {
    allowPublicKeyRetrieval = true;
  } else if (rawAllowPublicKeyRetrieval === 'false') {
    allowPublicKeyRetrieval = false;
  } else {
    throw new Error('DB_ALLOW_PUBLIC_KEY_RETRIEVAL must be "true" or "false"');
  }
}

if (isProduction && (!process.env.DB_PASSWORD || process.env.DB_PASSWORD === 'fbs_pass')) {
  throw new Error('Production database configuration requires an explicit non-default DB_PASSWORD');
}

const baseConfig = {
  username: process.env.DB_USER || 'fbs_user',
  password: process.env.DB_PASSWORD || 'fbs_pass',
  database: process.env.DB_NAME || 'fbs_db',
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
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
  migrationStorageTableName: 'SequelizeMeta',
};

module.exports = {
  development: {
    ...baseConfig,
  },
  test: {
    ...baseConfig,
    logging: false,
  },
  production: {
    ...baseConfig,
    logging: false,
  },
};
