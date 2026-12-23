import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createValidatedMvpPricingConfig,
  getDefaultMvpPricingConfig,
  loadMvpPricingConfigFromEnv,
  PROVISIONAL_MVP_PRICING_POLICY,
} from '../../src/modules/flight/flight-pricing.config.js';

describe('flight-pricing.config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('accepts explicit "0" and valid non-negative VND values with trimmed whitespace', () => {
    const zeroConfig = loadMvpPricingConfigFromEnv({ FLIGHT_MVP_SERVICE_FEE_VND: '0' });
    expect(zeroConfig).toEqual({
      provisionalPolicyApproved: false,
      serviceFeeVnd: '0',
      policy: PROVISIONAL_MVP_PRICING_POLICY,
    });

    const trimmedConfig = loadMvpPricingConfigFromEnv({
      FLIGHT_MVP_SERVICE_FEE_VND: '  60000  ',
    });
    expect(trimmedConfig.serviceFeeVnd).toBe('60000');

    const decimalConfig = loadMvpPricingConfigFromEnv({
      FLIGHT_MVP_SERVICE_FEE_VND: '12500.50',
    });
    expect(decimalConfig.serviceFeeVnd).toBe('12500.50');

    const numericConfig = createValidatedMvpPricingConfig({
      provisionalPolicyApproved: false,
      serviceFeeVnd: 0,
      policy: PROVISIONAL_MVP_PRICING_POLICY,
    });
    expect(numericConfig.serviceFeeVnd).toBe(0);
  });

  it('rejects missing, empty, whitespace-only, negative, NaN, Infinity, and malformed values', () => {
    const invalidEnvValues: Array<string | undefined> = [
      undefined,
      '',
      '   ',
      '\t\n',
      '-1',
      '-0.01',
      'NaN',
      'Infinity',
      '-Infinity',
      '12abc',
      '1,000',
      '1_000',
      '1e5',
      '.5',
      '10.',
      '+100',
    ];

    for (const value of invalidEnvValues) {
      expect(() =>
        loadMvpPricingConfigFromEnv({ FLIGHT_MVP_SERVICE_FEE_VND: value }),
      ).toThrow();
    }

    for (const numericValue of [
      -1,
      -0.01,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(() =>
        createValidatedMvpPricingConfig({
          provisionalPolicyApproved: false,
          serviceFeeVnd: numericValue,
          policy: PROVISIONAL_MVP_PRICING_POLICY,
        }),
      ).toThrow();
    }
  });

  it('fails fast on loadMvpPricingConfigFromEnv when FLIGHT_MVP_SERVICE_FEE_VND is invalid and resolves getDefaultMvpPricingConfig()', () => {
    expect(() =>
      loadMvpPricingConfigFromEnv({ FLIGHT_MVP_SERVICE_FEE_VND: '' }),
    ).toThrow();

    const defaultConfig = getDefaultMvpPricingConfig();
    expect(defaultConfig.provisionalPolicyApproved).toBe(false);
    expect(defaultConfig.serviceFeeVnd).toBeDefined();
    expect(defaultConfig.policy).toEqual(PROVISIONAL_MVP_PRICING_POLICY);

    const customEnvConfig = loadMvpPricingConfigFromEnv({
      FLIGHT_MVP_SERVICE_FEE_VND: ' 45000 ',
    });
    expect(customEnvConfig.provisionalPolicyApproved).toBe(false);
    expect(customEnvConfig.serviceFeeVnd).toBe('45000');
  });
});
