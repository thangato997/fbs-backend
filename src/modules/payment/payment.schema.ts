import { z } from 'zod';

const MAX_SAFE_ID = Number.MAX_SAFE_INTEGER;
const MAX_RETURN_URL_LENGTH = 2048;
const MAX_COMPANY_NAME_LENGTH = 255;
const TAX_CODE_PATTERN = /^\d{10}(-\d{3})?$/;

export const PAYMENT_METHODS = [
  'VNPAY_QR',
  'MOMO',
  'ZALOPAY',
  'SHOPEEPAY',
  'NAPAS_ATM',
  'CARD_INTL',
] as const;

export type PaymentMethodValue = (typeof PAYMENT_METHODS)[number];

const paymentMethodSchema = z.enum(PAYMENT_METHODS);

const httpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_RETURN_URL_LENGTH)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'returnUrl must be a valid http(s) URL');

const EMAIL_SCHEMA = z.string().trim().email().max(120);

export function parseAllowedReturnOrigins(
  rawAllowedOrigins: string | undefined,
  frontendUrl: string,
): Set<string> {
  const origins = new Set<string>();
  const candidates = [
    frontendUrl,
    ...(rawAllowedOrigins?.split(',').map((entry) => entry.trim()).filter(Boolean) ?? []),
  ];
  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed entries here; env.ts fails fast at startup.
    }
  }
  return origins;
}

export function isAllowedReturnUrl(
  rawUrl: string,
  allowedOrigins: ReadonlySet<string>,
  requireHttps: boolean,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (requireHttps && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  return allowedOrigins.has(parsed.origin);
}

export const vatInvoiceSchema = z
  .object({
    required: z.boolean(),
    taxCode: z.string().trim().max(20).optional(),
    companyName: z.string().trim().max(MAX_COMPANY_NAME_LENGTH).optional(),
    address: z.string().trim().max(500).optional(),
    email: z.string().trim().max(120).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.required) {
      return;
    }
    if (!value.taxCode || !TAX_CODE_PATTERN.test(value.taxCode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['taxCode'],
        message: 'Tax code must match ^\\d{10}(-\\d{3})?$',
      });
    }
    if (!value.companyName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['companyName'],
        message: 'Company name is required when a VAT invoice is requested',
      });
    }
    if (!value.address) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['address'],
        message: 'Address is required when a VAT invoice is requested',
      });
    }
    if (!value.email || !EMAIL_SCHEMA.safeParse(value.email).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['email'],
        message: 'A valid email is required when a VAT invoice is requested',
      });
    }
  });

export const initiatePaymentSchema = z.object({
  bookingId: z.number().int().positive().max(MAX_SAFE_ID),
  paymentMethod: paymentMethodSchema,
  returnUrl: httpUrlSchema,
  vatInvoice: vatInvoiceSchema.optional(),
});

export const gatewayParamSchema = z.object({
  gateway: z.enum(['vnpay', 'momo', 'napas']),
});

export type InitiatePaymentInput = z.infer<typeof initiatePaymentSchema>;
export type VatInvoiceInput = z.infer<typeof vatInvoiceSchema>;
