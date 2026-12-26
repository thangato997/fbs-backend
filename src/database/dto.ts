import { Decimal } from 'decimal.js';

/**
 * Converts a MySQL DECIMAL string, number, or Decimal instance to an integer VND number
 * using ROUND_HALF_UP to avoid floating-point drift.
 */
export function toVndNumber(value: string | number | Decimal): number {
  const dec = value instanceof Decimal ? value : new Decimal(value);
  const rounded = dec.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  if (!Number.isSafeInteger(rounded)) {
    throw new RangeError(`VND amount exceeds safe integer range: ${String(value)}`);
  }
  return rounded;
}

/**
 * Converts a MySQL BIGINT UNSIGNED string or number to a safe JS integer.
 * Throws if the value exceeds Number.MAX_SAFE_INTEGER or is not a valid integer.
 */
export function toSafeId(value: string | number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new RangeError(`Unsafe or invalid database ID: ${String(value)}`);
  }
  return num;
}
