import { z } from 'zod';
import { CabinClass } from '../../database/models/FlightFareClass.model.js';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const IATA_AIRPORT_PATTERN = /^[A-Z]{3}$/;
const IATA_AIRLINE_PATTERN = /^[A-Z0-9]{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) {
    return false;
  }
  const parts = value.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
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

const airportCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(
    z
      .string()
      .regex(IATA_AIRPORT_PATTERN, 'Airport code must be a 3-letter IATA code'),
  );

export const flightSearchSegmentSchema = z
  .object({
    origin: airportCodeSchema,
    destination: airportCodeSchema,
    departDate: isoDateSchema,
  })
  .superRefine((segment, ctx) => {
    if (segment.origin === segment.destination) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['destination'],
        message: 'Destination airport must differ from origin airport',
      });
    }
  });

export const departureTimeSlotSchema = z.enum([
  'EARLY_MORNING',
  'MORNING',
  'AFTERNOON',
  'EVENING',
]);

export const flightSearchSortBySchema = z.enum([
  'PRICE_ASC',
  'DURATION_ASC',
  'DEPARTURE_ASC',
  'DEPARTURE_DESC',
]);

export const flightSearchFiltersSchema = z
  .object({
    airlineCodes: z
      .array(
        z
          .string()
          .trim()
          .transform((value) => value.toUpperCase())
          .pipe(
            z
              .string()
              .regex(IATA_AIRLINE_PATTERN, 'Airline code must be a 2-character IATA code'),
          ),
      )
      .max(20)
      .optional(),
    maxStops: z.number().int().min(0).max(2).optional(),
    departureTimeSlots: z.array(departureTimeSlotSchema).max(4).optional(),
    priceRange: z
      .object({
        min: z.number().finite().nonnegative().optional(),
        max: z.number().finite().nonnegative().optional(),
      })
      .superRefine((range, ctx) => {
        if (
          range.min !== undefined &&
          range.max !== undefined &&
          range.min > range.max
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['max'],
            message: 'priceRange.max must be greater than or equal to priceRange.min',
          });
        }
      })
      .optional(),
  })
  .optional();

export const flightSearchSchema = z
  .object({
    tripType: z.enum(['ONE_WAY', 'ROUND_TRIP', 'MULTI_CITY']),
    segments: z.array(flightSearchSegmentSchema).min(1).max(5),
    passengers: z
      .object({
        adult: z.number().int().min(1).max(9),
        child: z.number().int().min(0).max(8),
        infant: z.number().int().min(0).max(9),
      })
      .superRefine((passengers, ctx) => {
        if (passengers.adult + passengers.child > 9) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['child'],
            message: 'Total adult and child passengers must not exceed 9 (BR-03)',
          });
        }
        if (passengers.infant > passengers.adult) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['infant'],
            message: 'Infant count must not exceed adult count (BR-02)',
          });
        }
      }),
    cabinClass: z.nativeEnum(CabinClass),
    directOnly: z.boolean().default(false),
    filters: flightSearchFiltersSchema,
    sortBy: flightSearchSortBySchema.default('PRICE_ASC'),
    page: z.number().int().min(0).max(1000).default(0),
    size: z.number().int().min(1).max(100).default(20),
  })
  .superRefine((payload, ctx) => {
    if (payload.tripType === 'MULTI_CITY') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tripType'],
        message: 'MULTI_CITY search is not supported in this phase',
      });
      return;
    }

    if (payload.tripType === 'ONE_WAY' && payload.segments.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['segments'],
        message: 'ONE_WAY search requires exactly 1 segment',
      });
      return;
    }

    if (payload.tripType === 'ROUND_TRIP') {
      if (payload.segments.length !== 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['segments'],
          message: 'ROUND_TRIP search requires exactly 2 segments',
        });
        return;
      }

      const outbound = payload.segments[0];
      const inbound = payload.segments[1];
      if (!outbound || !inbound) {
        return;
      }

      if (inbound.departDate < outbound.departDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['segments', 1, 'departDate'],
          message: 'Return date must be on or after departure date',
        });
      }

      if (inbound.origin !== outbound.destination) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['segments', 1, 'origin'],
          message: 'Return origin must match outbound destination',
        });
      }

      if (inbound.destination !== outbound.origin) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['segments', 1, 'destination'],
          message: 'Return destination must match outbound origin',
        });
      }
    }
  });

export type FlightSearchInput = z.infer<typeof flightSearchSchema>;
export type FlightSearchSegmentInput = z.infer<typeof flightSearchSegmentSchema>;
export type DepartureTimeSlot = z.infer<typeof departureTimeSlotSchema>;
export type FlightSearchSortBy = z.infer<typeof flightSearchSortBySchema>;
