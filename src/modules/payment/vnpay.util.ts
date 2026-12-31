import { createHmac, timingSafeEqual } from 'node:crypto';

export const VNPAY_VERSION = '2.1.0';
export const VNPAY_COMMAND = 'pay';
export const VNPAY_REQUIRED_IPN_FIELDS = [
  'vnp_TxnRef',
  'vnp_Amount',
  'vnp_ResponseCode',
  'vnp_SecureHash',
] as const;

const VNPAY_EXCLUDED_SIGNATURE_KEYS = new Set(['vnp_SecureHash', 'vnp_SecureHashType']);
const VNPAY_HEX_SHA512_PATTERN = /^[0-9a-f]{128}$/;
const VNPAY_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;
const IPV4_PATTERN = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export type VnpayParamValue = string | number | boolean | null | undefined;
export type VnpayParams = Record<string, VnpayParamValue>;

export function encodeVnpayValue(value: string): string {
  // VNPay v2.1.0 signs URL-encoded values with spaces represented as '+'.
  return encodeURIComponent(value).replace(/%20/g, '+');
}

function sanitizeParams(params: VnpayParams): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) {
      continue;
    }
    const stringValue = String(value);
    // VNPay v2.1.0 excludes empty-string parameters when building vnp_SecureHash.
    if (stringValue === '') {
      continue;
    }
    result[key] = stringValue;
  }
  return result;
}

function buildSortedEncodedEntries(params: VnpayParams): Array<[string, string]> {
  const sanitized = sanitizeParams(params);
  return Object.keys(sanitized)
    .filter((key) => !VNPAY_EXCLUDED_SIGNATURE_KEYS.has(key))
    .sort()
    .map((key) => [encodeURIComponent(key), encodeVnpayValue(sanitized[key] ?? '')]);
}

export function buildVnpaySignData(params: VnpayParams): string {
  return buildSortedEncodedEntries(params)
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
}

export function signVnpayParams(params: VnpayParams, hashSecret: string): string {
  const signData = buildVnpaySignData(params);
  return createHmac('sha512', hashSecret).update(Buffer.from(signData, 'utf8')).digest('hex');
}

export function verifyVnpaySignature(
  params: VnpayParams,
  providedHash: string | null | undefined,
  hashSecret: string,
): boolean {
  if (!providedHash) {
    return false;
  }
  const normalized = providedHash.trim().toLowerCase();
  if (!VNPAY_HEX_SHA512_PATTERN.test(normalized)) {
    return false;
  }
  const expected = signVnpayParams(params, hashSecret);
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const providedBuffer = Buffer.from(normalized, 'utf8');
  if (expectedBuffer.length !== providedBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, providedBuffer);
}

export function buildVnpayPaymentUrl(options: {
  baseUrl: string;
  params: VnpayParams;
  hashSecret: string;
}): string {
  const { baseUrl, params, hashSecret } = options;
  const entries = buildSortedEncodedEntries(params);
  const signData = entries.map(([key, value]) => `${key}=${value}`).join('&');
  const secureHash = createHmac('sha512', hashSecret)
    .update(Buffer.from(signData, 'utf8'))
    .digest('hex');
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}${signData}&vnp_SecureHashType=HmacSHA512&vnp_SecureHash=${secureHash}`;
}

export function formatVnpayDateTime(date: Date): string {
  if (!Number.isFinite(date.getTime())) {
    throw new RangeError('Invalid date passed to formatVnpayDateTime');
  }
  // VNPay expects GMT+7 Vietnam local time formatted as yyyyMMddHHmmss.
  const shifted = new Date(date.getTime() + VNPAY_TIMEZONE_OFFSET_MS);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}${pad(shifted.getUTCHours())}${pad(shifted.getUTCMinutes())}${pad(shifted.getUTCSeconds())}`;
}

export function normalizeVnpayIpAddress(rawIp: string | null | undefined): string {
  if (!rawIp) {
    return '127.0.0.1';
  }
  let candidate = rawIp.split(',')[0]?.trim() ?? '';
  if (candidate.startsWith('::ffff:')) {
    candidate = candidate.slice('::ffff:'.length);
  }
  return IPV4_PATTERN.test(candidate) ? candidate : '127.0.0.1';
}

export function normalizeVnpayParams(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value === 'string') {
      result[key] = value;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      result[key] = String(value);
    } else if (Array.isArray(value) && typeof value[0] === 'string') {
      result[key] = value[0];
    }
  }
  return result;
}

export function findMissingVnpayFields(params: Record<string, string>): string[] {
  return VNPAY_REQUIRED_IPN_FIELDS.filter((field) => !params[field]?.trim());
}
