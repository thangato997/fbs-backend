import { z } from 'zod';
import { PassengerType } from '../../database/models/BookingPassenger.model.js';

export const PASSENGER_TITLES = ['MR', 'MS', 'MRS', 'MSTR', 'MISS'] as const;
export type BookingPassengerTitle = (typeof PASSENGER_TITLES)[number];

const MAX_SAFE_ID = Number.MAX_SAFE_INTEGER;
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PASSENGER_NAME_PATTERN = /^[A-Z ]+$/;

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

export const bookingPassengerSchema = z.object({
  tempId: z.string().min(1).max(32),
  type: z.nativeEnum(PassengerType),
  title: z.enum(PASSENGER_TITLES),
  lastName: z.string().min(1).max(50).regex(PASSENGER_NAME_PATTERN),
  firstName: z.string().min(1).max(50).regex(PASSENGER_NAME_PATTERN),
  dob: dateOnlySchema,
  nationality: z.string().regex(/^[A-Z]{2}$/),
  documentNumber: z.string().min(1).max(50).nullable().optional(),
  passportExpiry: dateOnlySchema.nullable().optional(),
  accompanyingAdtTempId: z.string().min(1).max(32).nullable().optional(),
  saveToProfile: z.boolean().default(false),
});

const createBookingBaseSchema = z.object({
  repriceToken: z.string().min(1),
  contact: z.object({
    fullName: z.string().min(1).max(120),
    email: z.string().email().max(120),
    phone: z.string().min(1).max(20),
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
  passengers: z.array(bookingPassengerSchema).min(1).max(9),
  seatSelections: z
    .array(
      z.object({
        flightId: z.number().int().positive().max(MAX_SAFE_ID),
        passengerTempId: z.string().min(1).max(32),
        seatNumber: z.string().min(1).max(5),
      }),
    )
    .default([]),
  sessionId: z.string().min(1).max(64).nullable().optional(),
  promoCode: z.string().nullable().optional(),
  ancillaries: z.array(z.unknown()).optional(),
});

// Voucher (BE-17) and ancillaries (BE-16) are not implemented yet; reject them explicitly
// so the customer is never charged a different amount than the one quoted.
export const createBookingSchema = createBookingBaseSchema.superRefine((body, ctx) => {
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
