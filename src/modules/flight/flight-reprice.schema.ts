import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { createPassengerCountsSchema } from './flight-common.js';

export const repricePassengerCountsSchema = createPassengerCountsSchema({
  defaultZero: true,
});

export const repriceSelectedSegmentSchema = z.object({
  flightId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  fareClassId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  quotedTotalAmount: z
    .number()
    .finite()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER),
});

export const flightRepriceSchema = z
  .object({
    selectedSegments: z.array(repriceSelectedSegmentSchema).min(1).max(5),
    passengers: repricePassengerCountsSchema,
  })
  .superRefine((payload, ctx) => {
    const seenFlightIds = new Map<number, number>();
    payload.selectedSegments.forEach((segment, index) => {
      const firstIndex = seenFlightIds.get(segment.flightId);
      if (firstIndex !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['selectedSegments', index, 'flightId'],
          message: `flightId ${segment.flightId} is duplicated in selectedSegments (first seen at index ${firstIndex})`,
        });
      } else {
        seenFlightIds.set(segment.flightId, index);
      }
    });

    const quotedTotal = payload.selectedSegments.reduce(
      (sum, segment) => sum.plus(new Decimal(segment.quotedTotalAmount)),
      new Decimal(0),
    );
    if (quotedTotal.gt(Number.MAX_SAFE_INTEGER)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['selectedSegments'],
        message: 'Total quotedTotalAmount exceeds the safe integer range',
      });
    }
  });

export type RepriceInput = z.infer<typeof flightRepriceSchema>;
export type RepriceSelectedSegmentInput = z.infer<typeof repriceSelectedSegmentSchema>;
export type RepricePassengerCountsInput = z.infer<typeof repricePassengerCountsSchema>;
