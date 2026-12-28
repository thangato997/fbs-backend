import { z } from 'zod';

function createPositiveSafeIdSchema(fieldName: string) {
  return z
    .string({ required_error: `${fieldName} is required` })
    .regex(/^[1-9]\d*$/, `${fieldName} must be a positive integer string`)
    .transform(Number)
    .pipe(
      z
        .number()
        .int(`${fieldName} must be an integer`)
        .positive(`${fieldName} must be positive`)
        .max(Number.MAX_SAFE_INTEGER, `${fieldName} exceeds the safe integer range`),
    );
}

export const fareRulesParamsSchema = z.object({
  flightId: createPositiveSafeIdSchema('flightId'),
});

export const fareRulesQuerySchema = z.object({
  fareClassId: createPositiveSafeIdSchema('fareClassId'),
});

export type FareRulesParams = z.infer<typeof fareRulesParamsSchema>;
export type FareRulesQuery = z.infer<typeof fareRulesQuerySchema>;
