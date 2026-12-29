import { z } from 'zod';
import { PassengerType } from '../../database/models/BookingPassenger.model.js';
import { normalizeVietnamesePhone } from '../common/phone.js';

export const PASSENGER_TITLES = ['MR', 'MS', 'MRS', 'MSTR', 'MISS'] as const;
export type BookingPassengerTitle = (typeof PASSENGER_TITLES)[number];

const MAX_SAFE_ID = Number.MAX_SAFE_INTEGER;
const MAX_SEATED_PASSENGERS = 9;
const MAX_TOTAL_PASSENGERS = 18; // BR-03: up to 9 seated (ADT + CHD) + up to 9 INF (BR-02: INF <= ADT)
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PASSENGER_NAME_PATTERN = /^[A-Z ]+$/;
const NORMALIZED_VN_PHONE_REGEX = /^0[1-9]\d{8,9}$/;
const E164_PHONE_REGEX = /^\+[1-9]\d{7,14}$/;
const SEAT_NUMBER_PATTERN = /^[A-Z0-9]+$/;

export function isIdempotencyKeyValid(value: string): boolean {
  return UUID_V4_PATTERN.test(value);
}

function isValidDateOnly(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isValidDateOnly, { message: 'Invalid calendar date' });

const passengerNameSchema = z
  .string()
  .transform((value) => value.trim().replace(/\s+/g, ' '))
  .pipe(
    z
      .string()
      .min(1, 'Name is required')
      .max(50, 'Name must be at most 50 characters')
      .regex(PASSENGER_NAME_PATTERN, 'Name must contain uppercase ASCII letters and spaces only')
      .refine((value) => /[A-Z]/.test(value), 'Name must contain at least one letter'),
  );

const nullableDocumentNumberSchema = z
  .union([
    z
      .string()
      .trim()
      .max(50, 'Document number must be at most 50 characters')
      .refine((value) => !/\s/.test(value), 'Document number must not contain whitespace')
      // AES-256-GCM hex ciphertext adds 58 chars of IV/tag framing; keep it inside VARCHAR(255).
      .refine(
        (value) => Buffer.byteLength(value, 'utf8') <= 90,
        'Document number is too long after encryption',
      )
      .transform((value) => (value.length === 0 ? null : value)),
    z.null(),
  ])
  .optional();

export const bookingPassengerSchema = z.object({
  tempId: z.string().trim().min(1).max(32),
  type: z.nativeEnum(PassengerType),
  title: z.enum(PASSENGER_TITLES),
  lastName: passengerNameSchema,
  firstName: passengerNameSchema,
  dob: dateOnlySchema,
  nationality: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}$/, 'Nationality must be a 2-letter country code')),
  documentNumber: nullableDocumentNumberSchema,
  passportExpiry: dateOnlySchema.nullable().optional(),
  accompanyingAdtTempId: z.string().trim().min(1).max(32).nullable().optional(),
  saveToProfile: z.boolean().default(false),
});

const createBookingBaseSchema = z.object({
  repriceToken: z.string().trim().min(1),
  contact: z.object({
    fullName: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(120),
    phone: z
      .string()
      .trim()
      .transform(normalizeVietnamesePhone)
      .refine(
        (value) =>
          (NORMALIZED_VN_PHONE_REGEX.test(value) || E164_PHONE_REGEX.test(value)) &&
          value.length <= 20,
        {
          message: 'Invalid phone number format',
        },
      ),
  }),
  segments: z
    .array(
      z.object({
        flightId: z.number().int().positive().max(MAX_SAFE_ID),
        fareClassId: z.number().int().positive().max(MAX_SAFE_ID),
      }),
    )
    .min(1)
    .max(5),
  passengers: z.array(bookingPassengerSchema).min(1).max(MAX_TOTAL_PASSENGERS),
  seatSelections: z
    .array(
      z.object({
        flightId: z.number().int().positive().max(MAX_SAFE_ID),
        passengerTempId: z.string().trim().min(1).max(32),
        seatNumber: z
          .string()
          .trim()
          .transform((value) => value.toUpperCase())
          .pipe(z.string().min(1).max(5).regex(SEAT_NUMBER_PATTERN, 'Invalid seat number format')),
      }),
    )
    .default([]),
  sessionId: z.string().trim().min(1).max(64).nullable().optional(),
  promoCode: z.string().nullable().optional(),
  ancillaries: z.array(z.unknown()).optional(),
});

// Voucher (BE-17) and ancillaries (BE-16) are not implemented yet; reject them explicitly
// so the customer is never charged a different amount than the one quoted.
export const createBookingSchema = createBookingBaseSchema.superRefine((body, ctx) => {
  const seatedCount = body.passengers.filter((p) => p.type !== PassengerType.INF).length;
  if (seatedCount > MAX_SEATED_PASSENGERS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['passengers'],
      message: 'Maximum 9 seated passengers (ADT + CHD) per booking (BR-03).',
    });
  }
  if (body.promoCode) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['promoCode'],
      message: 'Promotion codes are not supported yet (BE-17).',
    });
  }
  if (body.ancillaries && body.ancillaries.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ancillaries'],
      message: 'Ancillary services are not supported yet (BE-16).',
    });
  }
});

export type CreateBookingInput = z.infer<typeof createBookingSchema>;
export type BookingPassengerInput = z.infer<typeof bookingPassengerSchema>;
