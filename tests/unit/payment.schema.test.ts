import { describe, expect, it } from 'vitest';
import {
  gatewayParamSchema,
  initiatePaymentSchema,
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
});
