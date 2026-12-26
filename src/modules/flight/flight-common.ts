import type { Request } from 'express';
import { z } from 'zod';
import { FlightStatus } from '../../database/models/Flight.model.js';
import type { SupportedLocale } from './flight-search.timezone.js';

export type Clock = () => Date;

export const ELIGIBLE_FLIGHT_STATUSES = new Set<FlightStatus>([
  FlightStatus.ON_TIME,
  FlightStatus.DELAYED,
]);

export function resolveRequestLocale(req: Request): SupportedLocale {
  return req.language?.toLowerCase().startsWith('en') ? 'en' : 'vi';
}

export interface PassengerCountsSchemaOptions {
  defaultZero?: boolean;
}

export function createPassengerCountsSchema(
  options: PassengerCountsSchemaOptions = {},
) {
  const childSchema =
    options.defaultZero === true
      ? z.number().int().min(0).max(8).default(0)
      : z.number().int().min(0).max(8);
  const infantSchema =
    options.defaultZero === true
      ? z.number().int().min(0).max(9).default(0)
      : z.number().int().min(0).max(9);

  return z
    .object({
      adult: z.number().int().min(1).max(9),
      child: childSchema,
      infant: infantSchema,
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
    });
}
