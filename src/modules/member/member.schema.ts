import { z } from 'zod';
import { DocumentType, PassengerGender } from '../../database/index.js';
import { normalizeVietnamesePhone } from '../common/phone.js';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) {
    return false;
  }
  const [yearPart, monthPart, dayPart] = value.split('-');
  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

const isoDateSchema = z
  .string()
  .trim()
  .regex(ISO_DATE_PATTERN, 'Date must use YYYY-MM-DD format')
  .refine(isValidIsoDate, 'Date is not a valid calendar date');

const normalizedUppercaseNameSchema = z
  .string()
  .transform((value) => value.trim().replace(/\s+/g, ' '))
  .pipe(
    z
      .string()
      .min(1, 'Name is required')
      .max(50, 'Name must be at most 50 characters')
      .regex(/^[A-Z ]+$/, 'Name must contain uppercase ASCII letters and spaces only')
      .refine((value) => /[A-Z]/.test(value), 'Name must contain at least one letter'),
  );

const nullablePhoneSchema = z
  .union([
    z
      .string()
      .trim()
      .max(20, 'Phone must be at most 20 characters')
      .transform((value) => (value.length === 0 ? null : normalizeVietnamesePhone(value))),
    z.null(),
  ])
  .optional();

const nullableDocumentNumberSchema = z
  .union([
    z
      .string()
      .trim()
      .max(64, 'Document number must be at most 64 characters')
      .refine((value) => !/\s/.test(value), 'Document number must not contain whitespace')
      // AES-GCM hex ciphertext adds 58 chars of IV/tag framing; keep it inside VARCHAR(255).
      .refine(
        (value) => Buffer.byteLength(value, 'utf8') <= 90,
        'Document number is too long after encryption',
      )
      .transform((value) => (value.length === 0 ? null : value)),
    z.null(),
  ])
  .optional();

const nullableDateSchema = isoDateSchema.nullable().optional();

export const updateMemberProfileSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Full name must be at least 2 characters')
    .max(120, 'Full name must be at most 120 characters'),
  phone: nullablePhoneSchema,
});

export const savePassengerSchema = z
  .object({
    title: z.enum(['MR', 'MS', 'MRS', 'MSTR', 'MISS']),
    lastName: normalizedUppercaseNameSchema,
    firstName: normalizedUppercaseNameSchema,
    gender: z.nativeEnum(PassengerGender),
    dob: isoDateSchema.refine(
      (value) => value <= new Date().toISOString().slice(0, 10),
      'Date of birth cannot be in the future',
    ),
    nationality: z
      .string()
      .trim()
      .transform((value) => value.toUpperCase())
      .pipe(z.string().regex(/^[A-Z]{2}$/, 'Nationality must be a 2-letter country code')),
    documentType: z.nativeEnum(DocumentType).default(DocumentType.PASSPORT),
    documentNumber: nullableDocumentNumberSchema,
    passportExpiry: nullableDateSchema,
    loyaltyCardNumber: z
      .union([
        z
          .string()
          .trim()
          .max(40, 'Loyalty card number must be at most 40 characters')
          .transform((value) => (value.length === 0 ? null : value)),
        z.null(),
      ])
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.passportExpiry && value.passportExpiry <= value.dob) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['passportExpiry'],
        message: 'Passport expiry must be after date of birth',
      });
    }
  });

export const savedPassengerIdParamsSchema = z.object({
  id: z.coerce
    .number()
    .int('Saved passenger id must be an integer')
    .positive('Saved passenger id must be positive')
    .max(Number.MAX_SAFE_INTEGER, 'Saved passenger id is not safe'),
});

export const bookingTabSchema = z.enum(['UPCOMING', 'COMPLETED', 'CANCELLED']);

export const memberBookingsQuerySchema = z.object({
  tab: bookingTabSchema.default('UPCOMING'),
  page: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
});

export type UpdateMemberProfileInput = z.infer<typeof updateMemberProfileSchema>;
export type SavePassengerInput = z.infer<typeof savePassengerSchema>;
export type SavedPassengerIdParams = z.infer<typeof savedPassengerIdParamsSchema>;
export type BookingTab = z.infer<typeof bookingTabSchema>;
export type MemberBookingsQuery = z.infer<typeof memberBookingsQuerySchema>;
