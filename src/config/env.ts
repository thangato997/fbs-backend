import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const DEV_DEFAULT_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DEV_DEFAULT_JWT_ACCESS_SECRET = 'dev-fbs-jwt-access-secret-change-in-production-32chars';
const DEV_DEFAULT_JWT_REFRESH_SECRET = 'dev-fbs-jwt-refresh-secret-change-in-production-32chars';
const DEV_DEFAULT_VNPAY_TMN_CODE = 'FBSDEV01';
const DEV_DEFAULT_VNPAY_HASH_SECRET = 'dev-fbs-vnpay-hash-secret-change-in-production-32chars';
const DEFAULT_VNPAY_PAYMENT_URL = 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
const NON_NEGATIVE_DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    FRONTEND_URL: z.string().url().default('http://localhost:5173'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .optional(),
    CORS_ORIGIN: z.string().default('*'),
    DB_HOST: z.string().default('localhost'),
    DB_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
    DB_NAME: z.string().default('fbs_db'),
    DB_USER: z.string().default('fbs_user'),
    DB_PASSWORD: z.string().default('fbs_pass'),
    DB_ALLOW_PUBLIC_KEY_RETRIEVAL: z.preprocess(
      (val) => {
        const normalized = typeof val === 'string' ? val.trim() : val;
        if (normalized === undefined || normalized === '') return undefined;
        if (normalized === true || normalized === 'true') return true;
        if (normalized === false || normalized === 'false') return false;
        return normalized;
      },
      z.boolean().optional(),
    ),
    REDIS_HOST: z.string().default('localhost'),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
    REDIS_PASSWORD: z.string().default(''),
    MAILPIT_HOST: z.string().default('localhost'),
    MAILPIT_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    MAIL_FROM: z.string().trim().min(1).default('no-reply@fbs.local'),
    MAIL_USERNAME: z.string().default(''),
    MAIL_PASSWORD: z.string().default(''),
    MAIL_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(3000),
    ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be a 64-character hex string (32 bytes)')
      .default(DEV_DEFAULT_ENCRYPTION_KEY),
    JWT_ACCESS_SECRET: z.string().min(16).default(DEV_DEFAULT_JWT_ACCESS_SECRET),
    JWT_REFRESH_SECRET: z.string().min(16).default(DEV_DEFAULT_JWT_REFRESH_SECRET),
    JWT_REPRICE_SECRET: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().min(16).optional(),
    ),
    JWT_ACCESS_EXPIRES_IN: z.coerce.number().int().min(60).default(3600),
    JWT_REFRESH_EXPIRES_IN: z.coerce.number().int().min(300).default(604800),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10),
    FLIGHT_MVP_SERVICE_FEE_VND: z
      .string()
      .trim()
      .regex(
        NON_NEGATIVE_DECIMAL_PATTERN,
        'FLIGHT_MVP_SERVICE_FEE_VND must be a valid non-negative decimal string',
      )
      .optional(),
    VNPAY_TMN_CODE: z.string().trim().min(1).max(32).default(DEV_DEFAULT_VNPAY_TMN_CODE),
    VNPAY_HASH_SECRET: z.string().min(16).default(DEV_DEFAULT_VNPAY_HASH_SECRET),
    VNPAY_PAYMENT_URL: z.string().url().default(DEFAULT_VNPAY_PAYMENT_URL),
    PAYMENT_ALLOWED_RETURN_ORIGINS: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z.string().trim().optional(),
    ),
  })
  .superRefine((val, ctx) => {
    if (val.NODE_ENV === 'production') {
      if (val.ENCRYPTION_KEY.toLowerCase() === DEV_DEFAULT_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ENCRYPTION_KEY'],
          message: 'Production must set a non-default 64-character hex ENCRYPTION_KEY',
        });
      }
      if (!val.DB_PASSWORD || val.DB_PASSWORD === 'fbs_pass') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DB_PASSWORD'],
          message: 'Production must set an explicit non-default DB_PASSWORD',
        });
      }
      if (val.JWT_ACCESS_SECRET === DEV_DEFAULT_JWT_ACCESS_SECRET || val.JWT_ACCESS_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACCESS_SECRET'],
          message: 'Production must set a non-default JWT_ACCESS_SECRET (>= 32 chars)',
        });
      }
      if (val.JWT_REFRESH_SECRET === DEV_DEFAULT_JWT_REFRESH_SECRET || val.JWT_REFRESH_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_REFRESH_SECRET'],
          message: 'Production must set a non-default JWT_REFRESH_SECRET (>= 32 chars)',
        });
      }
      if (val.JWT_ACCESS_SECRET === val.JWT_REFRESH_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_REFRESH_SECRET'],
          message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
        });
      }
      if (val.JWT_REPRICE_SECRET !== undefined) {
        if (val.JWT_REPRICE_SECRET.length < 32) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['JWT_REPRICE_SECRET'],
            message: 'Production JWT_REPRICE_SECRET must be at least 32 characters',
          });
        }
        if (
          val.JWT_REPRICE_SECRET === val.JWT_ACCESS_SECRET ||
          val.JWT_REPRICE_SECRET === val.JWT_REFRESH_SECRET
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['JWT_REPRICE_SECRET'],
            message: 'JWT_REPRICE_SECRET must differ from JWT_ACCESS_SECRET and JWT_REFRESH_SECRET',
          });
        }
      }
      if (val.FLIGHT_MVP_SERVICE_FEE_VND === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['FLIGHT_MVP_SERVICE_FEE_VND'],
          message: 'Production must set an explicit non-negative FLIGHT_MVP_SERVICE_FEE_VND',
        });
      }
      if (val.VNPAY_TMN_CODE === DEV_DEFAULT_VNPAY_TMN_CODE) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VNPAY_TMN_CODE'],
          message: 'Production must set an explicit VNPAY_TMN_CODE',
        });
      }
      if (
        val.VNPAY_HASH_SECRET === DEV_DEFAULT_VNPAY_HASH_SECRET ||
        val.VNPAY_HASH_SECRET.length < 32
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VNPAY_HASH_SECRET'],
          message: 'Production must set a non-default VNPAY_HASH_SECRET (>= 32 chars)',
        });
      }
      if (!val.VNPAY_PAYMENT_URL.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['VNPAY_PAYMENT_URL'],
          message: 'Production VNPAY_PAYMENT_URL must use HTTPS',
        });
      }
      if (!val.FRONTEND_URL.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['FRONTEND_URL'],
          message: 'Production FRONTEND_URL must use HTTPS',
        });
      }
    }
    if (val.PAYMENT_ALLOWED_RETURN_ORIGINS !== undefined) {
      const entries = val.PAYMENT_ALLOWED_RETURN_ORIGINS.split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      for (const entry of entries) {
        let parsedUrl: URL | null = null;
        try {
          parsedUrl = new URL(entry);
        } catch {
          parsedUrl = null;
        }
        if (
          !parsedUrl ||
          (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
          parsedUrl.username ||
          parsedUrl.password
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['PAYMENT_ALLOWED_RETURN_ORIGINS'],
            message: `Invalid return origin URL: ${entry}`,
          });
        } else if (val.NODE_ENV === 'production' && parsedUrl.protocol !== 'https:') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['PAYMENT_ALLOWED_RETURN_ORIGINS'],
            message: `Production PAYMENT_ALLOWED_RETURN_ORIGINS entries must use HTTPS: ${entry}`,
          });
        }
      }
    }
  })
  .transform((val) => ({
    ...val,
    FLIGHT_MVP_SERVICE_FEE_VND: val.FLIGHT_MVP_SERVICE_FEE_VND ?? '0',
  }));

export type Env = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: NodeJS.ProcessEnv): Env {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return parsed.data;
}

export const env: Env = parseEnv(process.env);
