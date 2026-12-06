import crypto from 'node:crypto';
import { env } from '../config/env.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const ENCRYPTED_PATTERN = /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/i;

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

export function attachDocumentNumberHooks<
  T extends { documentNumber?: string | null },
>(modelClass: {
  addHook(hookType: 'beforeSave', fn: (instance: T) => void): void;
  addHook(hookType: 'afterFind', fn: (result: T | readonly T[] | null) => void): void;
}): void {
  modelClass.addHook('beforeSave', (instance: T) => {
    if (
      typeof instance.documentNumber === 'string' &&
      instance.documentNumber.length > 0 &&
      !AesGcmCryptoUtil.isEncrypted(instance.documentNumber)
    ) {
      instance.documentNumber = AesGcmCryptoUtil.encrypt(instance.documentNumber);
    }
  });

  modelClass.addHook('afterFind', (result: T | readonly T[] | null) => {
    if (!result) return;
    const items = Array.isArray(result) ? result : [result];
    for (const item of items) {
      if (
        typeof item.documentNumber === 'string' &&
        AesGcmCryptoUtil.isEncrypted(item.documentNumber)
      ) {
        item.documentNumber = AesGcmCryptoUtil.decrypt(item.documentNumber);
      }
    }
  });
}
