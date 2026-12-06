import { describe, expect, it } from 'vitest';
import {
  AesGcmCryptoUtil,
  FlightFareClass,
  SeatInventory,
  sequelize,
  toSafeId,
  toVndNumber,
} from '../../src/database/index.js';

describe('database configuration & models (BE-02)', () => {
  it('configures Sequelize with UTC timezone and mysql2 decimal/date safety', () => {
    expect(sequelize.options.timezone).toBe('+00:00');
    expect(sequelize.options.dialectOptions).toMatchObject({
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

describe('AesGcmCryptoUtil', () => {
  it('encrypts with a fresh 12-byte IV per write and decrypts back to plaintext', () => {
    const plain = '079095001234';
    const c1 = AesGcmCryptoUtil.encrypt(plain);
    const c2 = AesGcmCryptoUtil.encrypt(plain);

    expect(c1).not.toBe(c2);
    expect(AesGcmCryptoUtil.isEncrypted(c1)).toBe(true);
    expect(AesGcmCryptoUtil.decrypt(c1)).toBe(plain);
    expect(AesGcmCryptoUtil.decrypt(c2)).toBe(plain);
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
