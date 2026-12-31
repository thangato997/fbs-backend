import { describe, expect, it } from 'vitest';
import {
  gatewayParamSchema,
  initiatePaymentSchema,
  isAllowedReturnUrl,
  parseAllowedReturnOrigins,
} from '../../src/modules/payment/payment.schema.js';

describe('payment schemas (BE-12)', () => {
  const validBody = {
    bookingId: 90012,
    paymentMethod: 'VNPAY_QR',
    returnUrl: 'https://fbs-web.vn/booking/result/VX8K9P',
  };

  it('accepts a valid initiate payment request without VAT invoice', () => {
    expect(initiatePaymentSchema.parse(validBody)).toEqual(validBody);
  });

  it('accepts all documented payment methods and a complete VAT invoice', () => {
    const parsed = initiatePaymentSchema.parse({
      ...validBody,
      paymentMethod: 'CARD_INTL',
      vatInvoice: {
        required: true,
        taxCode: '0312456789-123',
        companyName: 'CONG TY TNHH CONG NGHE ABC',
        address: '123 Nguyen Hue, Quan 1, TP. Ho Chi Minh',
        email: 'ketoan@abc-tech.vn',
      },
    });
    expect(parsed.vatInvoice?.required).toBe(true);
  });

  it('requires all VAT invoice fields when required=true', () => {
    const result = initiatePaymentSchema.safeParse({
      ...validBody,
      vatInvoice: { required: true, taxCode: '123' },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const fields = result.error.issues.map((issue) => issue.path.join('.'));
      expect(fields).toEqual(
        expect.arrayContaining([
          'vatInvoice.taxCode',
          'vatInvoice.companyName',
          'vatInvoice.address',
          'vatInvoice.email',
        ]),
      );
    }
  });

  it('rejects non-http return URLs and invalid booking IDs', () => {
    expect(
      initiatePaymentSchema.safeParse({ ...validBody, returnUrl: 'javascript:alert(1)' }).success,
    ).toBe(false);
    expect(initiatePaymentSchema.safeParse({ ...validBody, bookingId: 0 }).success).toBe(false);
    expect(initiatePaymentSchema.safeParse({ ...validBody, bookingId: 1.5 }).success).toBe(false);
    expect(
      initiatePaymentSchema.safeParse({ ...validBody, paymentMethod: 'BITCOIN' }).success,
    ).toBe(false);
  });

  it('validates webhook gateway path parameters against the OpenAPI enum', () => {
    expect(gatewayParamSchema.parse({ gateway: 'vnpay' })).toEqual({ gateway: 'vnpay' });
    expect(gatewayParamSchema.safeParse({ gateway: 'paypal' }).success).toBe(false);
  });

  it('allows empty optional VAT fields when required=false', () => {
    const parsed = initiatePaymentSchema.parse({
      ...validBody,
      vatInvoice: { required: false, taxCode: '', companyName: '', address: '', email: '' },
    });
    expect(parsed.vatInvoice?.required).toBe(false);
  });

  it('rejects invalid email when VAT invoice required=true', () => {
    const result = initiatePaymentSchema.safeParse({
      ...validBody,
      vatInvoice: {
        required: true,
        taxCode: '0312456789',
        companyName: 'ABC',
        address: '123 Street',
        email: 'not-an-email',
      },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toContain('vatInvoice.email');
    }
  });

  it('enforces allowed returnUrl origins and optional HTTPS requirement', () => {
    const allowed = parseAllowedReturnOrigins(
      'https://m.fbs-web.vn, http://localhost:5173',
      'https://fbs-web.vn',
    );
    expect(isAllowedReturnUrl('https://fbs-web.vn/booking/result/VX8K9P', allowed, true)).toBe(true);
    expect(isAllowedReturnUrl('https://m.fbs-web.vn/result', allowed, true)).toBe(true);
    expect(isAllowedReturnUrl('http://localhost:5173/result', allowed, false)).toBe(true);
    expect(isAllowedReturnUrl('http://localhost:5173/result', allowed, true)).toBe(false);
    expect(isAllowedReturnUrl('https://evil.example/steal', allowed, false)).toBe(false);
    expect(isAllowedReturnUrl('https://user:pass@fbs-web.vn/result', allowed, true)).toBe(false);
    expect(isAllowedReturnUrl('javascript:alert(1)', allowed, false)).toBe(false);
  });
});
