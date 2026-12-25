import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { env } from '../../config/env.js';
import type { FarePricingPolicy } from './flight-pricing.helper.js';

/**
 * Provisional MVP pricing policy pending team/PO approval:
 * - ADT: 100% baseFare + tax + surcharge + serviceFee
 * - CHD: 75% baseFare + tax + surcharge + serviceFee
 * - INF: 10% baseFare only (no tax, surcharge, or serviceFee)
 * - serviceFee: explicit value from env.FLIGHT_MVP_SERVICE_FEE_VND
 */
const STRICT_NON_NEGATIVE_DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/;

const serviceFeeVndSchema = z
  .union([z.string(), z.number()], {
    required_error: 'FLIGHT_MVP_SERVICE_FEE_VND is required',
    invalid_type_error: 'FLIGHT_MVP_SERVICE_FEE_VND must be a non-negative number or numeric string',
  })
  .transform((val, ctx) => {
    if (typeof val === 'number') {
      if (!Number.isFinite(val) || val < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'serviceFeeVnd must be a finite non-negative number',
        });
        return z.NEVER;
      }
      return val;
    }

    const trimmed = val.trim();
    if (trimmed.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'serviceFeeVnd must not be empty or whitespace-only',
      });
      return z.NEVER;
    }

    if (!STRICT_NON_NEGATIVE_DECIMAL_PATTERN.test(trimmed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'serviceFeeVnd must be a valid non-negative decimal string',
      });
      return z.NEVER;
    }

    const dec = new Decimal(trimmed);
    if (!dec.isFinite() || dec.isNegative()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'serviceFeeVnd must be a finite non-negative decimal',
      });
      return z.NEVER;
    }

    return trimmed;
  });

const ratioSchema = z
  .union([z.string().trim().min(1), z.number().finite()])
  .refine((val) => {
    try {
      const dec = new Decimal(val);
      return dec.isFinite() && !dec.isNegative() && dec.lte(1);
    } catch {
      return false;
    }
  }, 'Ratio must be between 0 and 1');

const feeApplicabilitySchema = z.object({
  tax: z.boolean(),
  surcharge: z.boolean(),
  serviceFee: z.boolean(),
});

export const mvpPricingConfigSchema = z.object({
  provisionalPolicyApproved: z.boolean(),
  serviceFeeVnd: serviceFeeVndSchema,
  policy: z.object({
    childBaseFareRatio: ratioSchema,
    infantBaseFareRatio: ratioSchema,
    childFeeApplicability: feeApplicabilitySchema,
    infantFeeApplicability: feeApplicabilitySchema,
  }),
});

export interface MvpFlightPricingConfig {
  provisionalPolicyApproved: boolean;
  serviceFeeVnd: string | number;
  policy: FarePricingPolicy;
}

export const PROVISIONAL_MVP_PRICING_POLICY: FarePricingPolicy = {
  childBaseFareRatio: '0.75',
  infantBaseFareRatio: '0.10',
  childFeeApplicability: {
    tax: true,
    surcharge: true,
    serviceFee: true,
  },
  infantFeeApplicability: {
    tax: false,
    surcharge: false,
    serviceFee: false,
  },
};

export function createValidatedMvpPricingConfig(
  input: MvpFlightPricingConfig,
): MvpFlightPricingConfig {
  return mvpPricingConfigSchema.parse(input);
}

export function loadMvpPricingConfigFromEnv(
  rawEnv: NodeJS.ProcessEnv = process.env,
): MvpFlightPricingConfig {
  return createValidatedMvpPricingConfig({
    provisionalPolicyApproved: false,
    serviceFeeVnd: rawEnv.FLIGHT_MVP_SERVICE_FEE_VND as string,
    policy: PROVISIONAL_MVP_PRICING_POLICY,
  });
}

let cachedDefaultMvpPricingConfig: MvpFlightPricingConfig | null = null;

export function getDefaultMvpPricingConfig(): MvpFlightPricingConfig {
  if (!cachedDefaultMvpPricingConfig) {
    cachedDefaultMvpPricingConfig = createValidatedMvpPricingConfig({
      provisionalPolicyApproved: false,
      serviceFeeVnd: env.FLIGHT_MVP_SERVICE_FEE_VND,
      policy: PROVISIONAL_MVP_PRICING_POLICY,
    });
  }
  return cachedDefaultMvpPricingConfig;
}
