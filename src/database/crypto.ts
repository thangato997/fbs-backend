import crypto from 'node:crypto';
import { env } from '../config/env.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const ENCRYPTED_PATTERN = /^[0-9a-f]{24}:[0-9a-f]{32}:(?:[0-9a-f]{2})*$/i;

function getKeyBuffer(hexKey: string = env.ENCRYPTION_KEY): Buffer {
  return Buffer.from(hexKey, 'hex');
}

export class AesGcmCryptoUtil {
  static isEncrypted(value: string): boolean {
    return ENCRYPTED_PATTERN.test(value);
  }

  static encrypt(plaintext: string, hexKey?: string): string {
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, getKeyBuffer(hexKey), iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  static decrypt(payload: string, hexKey?: string): string {
    if (!AesGcmCryptoUtil.isEncrypted(payload)) {
      return payload;
    }
    const [ivHex, authTagHex, encryptedHex] = payload.split(':') as [string, string, string];
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      getKeyBuffer(hexKey),
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encryptedHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }
}

export interface EncryptedColumnTarget {
  getDataValue(key: 'documentNumber'): string | null | undefined;
  setDataValue(key: 'documentNumber', value: string | null): void;
}

/**
 * Column descriptor for `documentNumber` that transparently encrypts on set
 * and decrypts on get across `create`, `bulkCreate`, `update`, `include`, and `toJSON`.
 */
export function encryptedDocumentNumberColumn(fieldName = 'document_number') {
  return {
    field: fieldName,
    get(this: EncryptedColumnTarget): string | null | undefined {
      const raw = this.getDataValue('documentNumber');
      if (typeof raw === 'string' && AesGcmCryptoUtil.isEncrypted(raw)) {
        return AesGcmCryptoUtil.decrypt(raw);
      }
      return raw;
    },
    set(this: EncryptedColumnTarget, value: string | null | undefined): void {
      if (value === undefined) {
        return;
      }
      if (typeof value === 'string' && value.length > 0 && !AesGcmCryptoUtil.isEncrypted(value)) {
        this.setDataValue('documentNumber', AesGcmCryptoUtil.encrypt(value));
      } else {
        this.setDataValue('documentNumber', value);
      }
    },
  };
}
