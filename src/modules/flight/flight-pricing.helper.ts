import { Decimal } from 'decimal.js';

export interface PassengerCounts {
  adult: number;
  child: number;
  infant: number;
}

export interface FareComponentsInput {
  baseFare: string | number | Decimal;
  taxAmount: string | number | Decimal;
  surcharge: string | number | Decimal;
  /**
   * Explicit platform markup / service fee per adult.
   * Must be provided by the caller (never silently defaulted).
   */
  serviceFee: string | number | Decimal;
}

export interface FeeApplicability {
  tax: boolean;
  surcharge: boolean;
  serviceFee: boolean;
}

export interface FarePricingPolicy {
  childBaseFareRatio: string | number | Decimal;
  infantBaseFareRatio: string | number | Decimal;
  childFeeApplicability: FeeApplicability;
  infantFeeApplicability: FeeApplicability;
  roundingMode?: Decimal.Rounding;
}

export interface AllInFareBreakdown {
  baseFare: number;
  taxAmount: number;
  surcharge: number;
  serviceFee: number;
  totalAllInPerAdult: number;
  totalAllInPerChild: number | null;
  totalAllInPerInfant: number | null;
  totalAllInAllPassengers: number;
  currency: 'VND';
}

function parseFiniteNonNegativeDecimal(
  raw: string | number | Decimal,
  fieldName: string,
): Decimal {
  if (typeof raw === 'string' && raw.trim().length === 0) {
    throw new RangeError(`${fieldName} must not be empty`);
  }
  if (typeof raw === 'number' && !Number.isFinite(raw)) {
    throw new RangeError(`${fieldName} must be a finite number`);
  }

  let dec: Decimal;
  try {
    dec = raw instanceof Decimal ? raw : new Decimal(raw);
  } catch {
    throw new RangeError(`${fieldName} is not a valid decimal value: ${String(raw)}`);
  }

  if (!dec.isFinite() || dec.isNegative()) {
    throw new RangeError(`${fieldName} must be a finite non-negative amount`);
  }
  return dec;
}

function parseRatio(raw: string | number | Decimal, fieldName: string): Decimal {
  const ratio = parseFiniteNonNegativeDecimal(raw, fieldName);
  if (ratio.gt(1)) {
    throw new RangeError(`${fieldName} must be between 0 and 1`);
  }
  return ratio;
}

function validatePassengerCounts(passengers: PassengerCounts): void {
  const entries: Array<[string, number]> = [
    ['passengers.adult', passengers.adult],
    ['passengers.child', passengers.child],
    ['passengers.infant', passengers.infant],
  ];
  for (const [field, value] of entries) {
    if (!Number.isInteger(value) || value < 0) {
      throw new RangeError(`${field} must be a non-negative integer`);
    }
  }
  if (passengers.adult < 1) {
    throw new RangeError('passengers.adult must be at least 1');
  }
}

function roundVnd(value: Decimal, roundingMode: Decimal.Rounding): number {
  return value.toDecimalPlaces(0, roundingMode).toNumber();
}

function computePassengerAllIn(params: {
  baseFare: Decimal;
  taxAmount: Decimal;
  surcharge: Decimal;
  serviceFee: Decimal;
  baseFareRatio: Decimal;
  applicability: FeeApplicability;
  roundingMode: Decimal.Rounding;
}): number {
  const {
    baseFare,
    taxAmount,
    surcharge,
    serviceFee,
    baseFareRatio,
    applicability,
    roundingMode,
  } = params;

  let total = baseFare.mul(baseFareRatio);
  if (applicability.tax) {
    total = total.plus(taxAmount);
  }
  if (applicability.surcharge) {
    total = total.plus(surcharge);
  }
  if (applicability.serviceFee) {
    total = total.plus(serviceFee);
  }
  return roundVnd(total, roundingMode);
}

/**
 * Pure, DB/HTTP-independent VND all-in fare calculator for BE-07 (search) and BE-09 (reprice).
 * Callers must pass explicit `serviceFee` and `policy` (no hidden defaults or invented rules).
 */
export function calculateAllInFare(params: {
  passengers: PassengerCounts;
  fareComponents: FareComponentsInput;
  policy: FarePricingPolicy;
}): AllInFareBreakdown {
  const { passengers, fareComponents, policy } = params;

  validatePassengerCounts(passengers);

  const roundingMode = policy.roundingMode ?? Decimal.ROUND_HALF_UP;
  const baseFareDec = parseFiniteNonNegativeDecimal(fareComponents.baseFare, 'fareComponents.baseFare');
  const taxDec = parseFiniteNonNegativeDecimal(fareComponents.taxAmount, 'fareComponents.taxAmount');
  const surchargeDec = parseFiniteNonNegativeDecimal(fareComponents.surcharge, 'fareComponents.surcharge');
  const serviceFeeDec = parseFiniteNonNegativeDecimal(fareComponents.serviceFee, 'fareComponents.serviceFee');

  const childRatio = parseRatio(policy.childBaseFareRatio, 'policy.childBaseFareRatio');
  const infantRatio = parseRatio(policy.infantBaseFareRatio, 'policy.infantBaseFareRatio');

  const baseFare = roundVnd(baseFareDec, roundingMode);
  const taxAmount = roundVnd(taxDec, roundingMode);
  const surcharge = roundVnd(surchargeDec, roundingMode);
  const serviceFee = roundVnd(serviceFeeDec, roundingMode);

  const totalAllInPerAdult = roundVnd(
    baseFareDec.plus(taxDec).plus(surchargeDec).plus(serviceFeeDec),
    roundingMode,
  );

  const totalAllInPerChild =
    passengers.child > 0
      ? computePassengerAllIn({
          baseFare: baseFareDec,
          taxAmount: taxDec,
          surcharge: surchargeDec,
          serviceFee: serviceFeeDec,
          baseFareRatio: childRatio,
          applicability: policy.childFeeApplicability,
          roundingMode,
        })
      : null;

  const totalAllInPerInfant =
    passengers.infant > 0
      ? computePassengerAllIn({
          baseFare: baseFareDec,
          taxAmount: taxDec,
          surcharge: surchargeDec,
          serviceFee: serviceFeeDec,
          baseFareRatio: infantRatio,
          applicability: policy.infantFeeApplicability,
          roundingMode,
        })
      : null;

  const totalAllInAllPassengers =
    totalAllInPerAdult * passengers.adult +
    (totalAllInPerChild ?? 0) * passengers.child +
    (totalAllInPerInfant ?? 0) * passengers.infant;

  return {
    baseFare,
    taxAmount,
    surcharge,
    serviceFee,
    totalAllInPerAdult,
    totalAllInPerChild,
    totalAllInPerInfant,
    totalAllInAllPassengers,
    currency: 'VND',
  };
}
