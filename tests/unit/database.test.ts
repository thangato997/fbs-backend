import { fileURLToPath } from 'node:url';
import { Op, QueryTypes, type Options, type Transaction } from 'sequelize';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import {
  AesGcmCryptoUtil,
  airportRepository,
  auditLogRepository,
  authTokenRepository,
  AuthTokenType,
  BookingPassenger,
  FlightFareClass,
  flightFareClassRepository,
  PassengerGender,
  PassengerType,
  promotionRepository,
  SavedPassenger,
  SeatInventory,
  sequelize,
  toSafeId,
  toVndNumber,
} from '../../src/database/index.js';

describe('database configuration & models (BE-02)', () => {
  it('configures Sequelize with UTC timezone and mysql2 decimal/date safety', () => {
    const seqOptions = (sequelize as unknown as { options: Options }).options;
    expect(seqOptions.timezone).toBe('+00:00');
    expect(seqOptions.dialectOptions).toMatchObject({
      decimalNumbers: false,
      dateStrings: false,
    });
  });

  it('registers all 18 Sequelize models', () => {
    const modelNames = Object.keys(sequelize.models).sort();
    expect(modelNames).toEqual([
      'Aircraft',
      'Airline',
      'Airport',
      'AuditLog',
      'AuthToken',
      'Booking',
      'BookingAncillary',
      'BookingPassenger',
      'BookingSegment',
      'Flight',
      'FlightFareClass',
      'Payment',
      'Promotion',
      'RefundExchangeRequest',
      'SavedPassenger',
      'SeatInventory',
      'Ticket',
      'User',
    ]);
  });

  it('enables Optimistic Locking on SeatInventory and FlightFareClass', () => {
    expect(SeatInventory.options.version).toBe('version');
    expect(FlightFareClass.options.version).toBe('version');
  });
});

describe('AesGcmCryptoUtil & passenger documentNumber encryption', () => {
  it('encrypts with a fresh 12-byte IV per write and decrypts back to plaintext', () => {
    const plain = '079095001234';
    const c1 = AesGcmCryptoUtil.encrypt(plain);
    const c2 = AesGcmCryptoUtil.encrypt(plain);

    expect(c1).not.toBe(c2);
    expect(AesGcmCryptoUtil.isEncrypted(c1)).toBe(true);
    expect(AesGcmCryptoUtil.decrypt(c1)).toBe(plain);
    expect(AesGcmCryptoUtil.decrypt(c2)).toBe(plain);
  });

  it('handles empty strings and rejects tampered ciphertexts', () => {
    const encryptedEmpty = AesGcmCryptoUtil.encrypt('');
    expect(AesGcmCryptoUtil.isEncrypted(encryptedEmpty)).toBe(true);
    expect(AesGcmCryptoUtil.decrypt(encryptedEmpty)).toBe('');

    const encrypted = AesGcmCryptoUtil.encrypt('C9812345');
    const [iv, tag, data] = encrypted.split(':') as [string, string, string];
    const tamperedTag = `${tag.slice(0, -1)}${tag.endsWith('0') ? '1' : '0'}`;
    expect(() => AesGcmCryptoUtil.decrypt(`${iv}:${tamperedTag}:${data}`)).toThrow();
  });

  it('encrypts documentNumber in dataValues and decrypts via getter/toJSON without dirtying hydrated records', () => {
    const plainDoc = '079095001234';
    const saved = SavedPassenger.build({
      userId: 1,
      title: 'MR',
      lastName: 'NGUYEN',
      firstName: 'VAN AN',
      gender: PassengerGender.MALE,
      dob: '1995-08-15',
      documentNumber: plainDoc,
    });

    const rawEncrypted = saved.getDataValue('documentNumber');
    expect(typeof rawEncrypted).toBe('string');
    expect(rawEncrypted).not.toBe(plainDoc);
    expect(AesGcmCryptoUtil.isEncrypted(rawEncrypted as string)).toBe(true);
    expect(saved.documentNumber).toBe(plainDoc);
    expect(saved.toJSON().documentNumber).toBe(plainDoc);

    const hydrated = BookingPassenger.build(
      {
        bookingId: 10,
        passengerType: PassengerType.ADT,
        title: 'MR',
        lastName: 'NGUYEN',
        firstName: 'VAN AN',
        dob: '1995-08-15',
        gender: PassengerGender.MALE,
        documentNumber: rawEncrypted as string,
      },
      { isNewRecord: false, raw: true },
    );

    expect(hydrated.documentNumber).toBe(plainDoc);
    expect(hydrated.changed()).toBe(false);
  });

  it('preserves null documentNumber without encrypting', () => {
    const pax = BookingPassenger.build({
      bookingId: 10,
      passengerType: PassengerType.INF,
      title: 'MISS',
      lastName: 'NGUYEN',
      firstName: 'BE',
      dob: '2025-01-10',
      gender: PassengerGender.FEMALE,
      documentNumber: null,
    });
    expect(pax.getDataValue('documentNumber')).toBeNull();
    expect(pax.documentNumber).toBeNull();
  });
});

describe('parseEnv production fail-fast guardrails', () => {
  it('rejects default ENCRYPTION_KEY and default DB_PASSWORD when NODE_ENV=production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
      }),
    ).toThrow(/ENCRYPTION_KEY/);

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        ENCRYPTION_KEY: 'a'.repeat(64),
      }),
    ).toThrow(/DB_PASSWORD/);
  });

  it('accepts explicit production secrets', () => {
    const parsed = parseEnv({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://fbs-web.vn',
      ENCRYPTION_KEY: 'a'.repeat(64),
      DB_PASSWORD: 'strong-prod-password',
      JWT_ACCESS_SECRET: 'prod-access-secret-at-least-32-chars-long',
      JWT_REFRESH_SECRET: 'prod-refresh-secret-at-least-32-chars-long',
      FLIGHT_MVP_SERVICE_FEE_VND: '0',
      VNPAY_TMN_CODE: 'PRODTMN01',
      VNPAY_HASH_SECRET: 'prod-vnpay-hash-secret-at-least-32-chars',
    });
    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.DB_PASSWORD).toBe('strong-prod-password');
    expect(parsed.FLIGHT_MVP_SERVICE_FEE_VND).toBe('0');
    expect(parsed.DB_ALLOW_PUBLIC_KEY_RETRIEVAL).toBeUndefined();
    expect(parsed.VNPAY_TMN_CODE).toBe('PRODTMN01');
  });

  it('rejects default VNPay credentials and non-HTTPS payment URL in production', () => {
    const prodBase = {
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://fbs-web.vn',
      ENCRYPTION_KEY: 'a'.repeat(64),
      DB_PASSWORD: 'strong-prod-password',
      JWT_ACCESS_SECRET: 'prod-access-secret-at-least-32-chars-long',
      JWT_REFRESH_SECRET: 'prod-refresh-secret-at-least-32-chars-long',
      FLIGHT_MVP_SERVICE_FEE_VND: '0',
      VNPAY_TMN_CODE: 'PRODTMN01',
      VNPAY_HASH_SECRET: 'prod-vnpay-hash-secret-at-least-32-chars',
    };
    expect(() => parseEnv({ ...prodBase, VNPAY_TMN_CODE: 'FBSDEV01' })).toThrow(/VNPAY_TMN_CODE/);
    expect(() =>
      parseEnv({
        ...prodBase,
        VNPAY_HASH_SECRET: 'dev-fbs-vnpay-hash-secret-change-in-production-32chars',
      }),
    ).toThrow(/VNPAY_HASH_SECRET/);
    expect(() => parseEnv({ ...prodBase, VNPAY_HASH_SECRET: 'too-short' })).toThrow(
      /VNPAY_HASH_SECRET/,
    );
    expect(() =>
      parseEnv({ ...prodBase, VNPAY_PAYMENT_URL: 'http://sandbox.vnpayment.vn/paymentv2/vpcpay.html' }),
    ).toThrow(/VNPAY_PAYMENT_URL/);
    expect(() =>
      parseEnv({ ...prodBase, FRONTEND_URL: 'http://localhost:5173' }),
    ).toThrow(/FRONTEND_URL/);
    expect(() =>
      parseEnv({ ...prodBase, PAYMENT_ALLOWED_RETURN_ORIGINS: 'not-a-url' }),
    ).toThrow(/PAYMENT_ALLOWED_RETURN_ORIGINS/);
    expect(() =>
      parseEnv({ ...prodBase, PAYMENT_ALLOWED_RETURN_ORIGINS: 'https://user:pass@fbs-web.vn' }),
    ).toThrow(/PAYMENT_ALLOWED_RETURN_ORIGINS/);
    expect(() =>
      parseEnv({ ...prodBase, PAYMENT_ALLOWED_RETURN_ORIGINS: 'http://fbs-web.vn' }),
    ).toThrow(/PAYMENT_ALLOWED_RETURN_ORIGINS/);
    expect(
      parseEnv({
        ...prodBase,
        PAYMENT_ALLOWED_RETURN_ORIGINS: 'https://fbs-web.vn, https://m.fbs-web.vn',
      }).PAYMENT_ALLOWED_RETURN_ORIGINS,
    ).toBe('https://fbs-web.vn, https://m.fbs-web.vn');
  });

  it('parses DB_ALLOW_PUBLIC_KEY_RETRIEVAL boolean strings and rejects invalid values', () => {
    expect(parseEnv({ DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'true' }).DB_ALLOW_PUBLIC_KEY_RETRIEVAL).toBe(true);
    expect(parseEnv({ DB_ALLOW_PUBLIC_KEY_RETRIEVAL: ' true ' }).DB_ALLOW_PUBLIC_KEY_RETRIEVAL).toBe(true);
    expect(parseEnv({ DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'false' }).DB_ALLOW_PUBLIC_KEY_RETRIEVAL).toBe(false);
    expect(parseEnv({ DB_ALLOW_PUBLIC_KEY_RETRIEVAL: ' false ' }).DB_ALLOW_PUBLIC_KEY_RETRIEVAL).toBe(false);
    expect(parseEnv({ DB_ALLOW_PUBLIC_KEY_RETRIEVAL: '  ' }).DB_ALLOW_PUBLIC_KEY_RETRIEVAL).toBeUndefined();
    expect(() => parseEnv({ DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'yes' })).toThrow(/DB_ALLOW_PUBLIC_KEY_RETRIEVAL/);
  });
});

describe('sequelize-cli config.cjs DB_ALLOW_PUBLIC_KEY_RETRIEVAL parity', () => {
  const originalEnv = { ...process.env };
  const configPath = new URL('../../src/database/config.cjs', import.meta.url);

  async function loadConfig(overrides: Record<string, string | undefined>) {
    process.env = { ...originalEnv };
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
    vi.resetModules();
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const resolved = require.resolve(fileURLToPath(configPath));
    delete require.cache[resolved];
    return require(resolved) as {
      development: { dialectOptions: { allowPublicKeyRetrieval?: boolean } };
      production: { dialectOptions: { allowPublicKeyRetrieval?: boolean } };
    };
  }

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('falls back to !isProduction on blank/missing value and rejects invalid values', async () => {
    const devBlank = await loadConfig({ NODE_ENV: 'development', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: '   ' });
    expect(devBlank.development.dialectOptions.allowPublicKeyRetrieval).toBe(true);

    const devFalse = await loadConfig({ NODE_ENV: 'development', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'false' });
    expect(devFalse.development.dialectOptions.allowPublicKeyRetrieval).toBeUndefined();

    const prodBlank = await loadConfig({
      NODE_ENV: 'production',
      DB_PASSWORD: 'strong-prod-password',
      DB_ALLOW_PUBLIC_KEY_RETRIEVAL: '',
    });
    expect(prodBlank.production.dialectOptions.allowPublicKeyRetrieval).toBeUndefined();

    await expect(
      loadConfig({ NODE_ENV: 'development', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'yes' }),
    ).rejects.toThrow(/DB_ALLOW_PUBLIC_KEY_RETRIEVAL/);
  });
});

describe('DTO precision helpers', () => {
  it('converts DECIMAL strings to rounded integer VND', () => {
    expect(toVndNumber('1690000.00')).toBe(1690000);
    expect(toVndNumber('1690000.50')).toBe(1690001);
  });

  it('validates safe integer IDs', () => {
    expect(toSafeId('42')).toBe(42);
    expect(() => toSafeId('9007199254740993')).toThrow(RangeError);
  });
});

describe('repositories & atomic helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('AirportRepository.searchByKeyword escapes LIKE wildcards, uses IATA prefix, and clamps limit', async () => {
    const findAllSpy = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    expect(await airportRepository.searchByKeyword('   ')).toEqual([]);
    expect(findAllSpy).not.toHaveBeenCalled();

    await airportRepository.searchByKeyword('sg_n%', 200);
    expect(findAllSpy).toHaveBeenCalledTimes(1);
    const callArg = findAllSpy.mock.calls[0]?.[0];
    expect(callArg?.limit).toBe(50);
    const whereObj = callArg?.where as Record<
      symbol,
      Array<Record<string, Record<symbol, string>>>
    >;
    expect(whereObj[Op.or]).toEqual([
      { codeIata: { [Op.like]: 'SG\\_N\\%%' } },
      { cityName: { [Op.like]: '%sg\\_n\\%%' } },
      { airportName: { [Op.like]: '%sg\\_n\\%%' } },
    ]);
  });

  it('AuthTokenRepository.findActiveByUserAndType scopes active tokens by userId and tokenType', async () => {
    const findAllSpy = vi.spyOn(authTokenRepository, 'findAll').mockResolvedValue([]);
    await authTokenRepository.findActiveByUserAndType(7, AuthTokenType.OTP_VERIFY);

    expect(findAllSpy).toHaveBeenCalledTimes(1);
    const callArg = findAllSpy.mock.calls[0]?.[0];
    expect(callArg?.where).toMatchObject({
      userId: 7,
      tokenType: AuthTokenType.OTP_VERIFY,
    });
  });

  it('FlightFareClassRepository atomic seat helpers execute parameterized UPDATE queries', async () => {
    const fakeTx = {} as Transaction;
    const querySpy = vi.spyOn(sequelize, 'query').mockResolvedValue([[], 1] as never);

    const decremented = await flightFareClassRepository.decrementSeatsAvailable(12, 2, 0, fakeTx);
    expect(decremented).toBe(true);
    expect(querySpy).toHaveBeenCalledWith(
      expect.stringContaining('seats_available = seats_available - :count'),
      expect.objectContaining({
        replacements: { id: 12, count: 2, version: 0 },
        type: QueryTypes.UPDATE,
        transaction: fakeTx,
      }),
    );

    const incremented = await flightFareClassRepository.incrementSeatsAvailable(12, 2, fakeTx);
    expect(incremented).toBe(true);
    await expect(
      flightFareClassRepository.decrementSeatsAvailable(12, 0, 0, fakeTx),
    ).rejects.toThrow(RangeError);
  });

  it('PromotionRepository atomic voucher helpers enforce usage_limit and UTC window', async () => {
    const fakeTx = {} as Transaction;
    const querySpy = vi.spyOn(sequelize, 'query').mockResolvedValue([[], 0] as never);

    const claimed = await promotionRepository.incrementUsedCountAtomic(99, fakeTx);
    expect(claimed).toBe(false);
    expect(querySpy).toHaveBeenCalledWith(
      expect.stringContaining('used_count < usage_limit'),
      expect.objectContaining({
        replacements: { id: 99 },
        type: QueryTypes.UPDATE,
        transaction: fakeTx,
      }),
    );

    querySpy.mockResolvedValueOnce([[], 1] as never);
    const released = await promotionRepository.decrementUsedCountAtomic(99, fakeTx);
    expect(released).toBe(true);
  });

  it('AuditLogRepository enforces append-only surface without update/delete methods', () => {
    expect('updateWhere' in auditLogRepository).toBe(false);
    expect('deleteWhere' in auditLogRepository).toBe(false);
  });
});
