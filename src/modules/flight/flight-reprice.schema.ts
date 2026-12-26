import { z } from 'zod';

export const repricePassengerCountsSchema = z
  .object({
    adult: z.number().int().min(1).max(9),
    child: z.number().int().min(0).max(8).default(0),
    infant: z.number().int().min(0).max(9).default(0),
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

export const repriceSelectedSegmentSchema = z.object({
  flightId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  fareClassId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  quotedTotalAmount: z.number().finite().nonnegative(),
});

export const flightRepriceSchema = z.object({
  selectedSegments: z.array(repriceSelectedSegmentSchema).min(1).max(5),
  passengers: repricePassengerCountsSchema,
});

export type RepriceInput = z.infer<typeof flightRepriceSchema>;
export type RepriceSelectedSegmentInput = z.infer<typeof repriceSelectedSegmentSchema>;
export type RepricePassengerCountsInput = z.infer<typeof repricePassengerCountsSchema>;
