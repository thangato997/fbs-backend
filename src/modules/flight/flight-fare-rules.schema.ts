import { z } from 'zod';

const id = z.string().regex(/^\d+$/).transform(Number).pipe(
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
);

export const fareRulesParamsSchema = z.object({ flightId: id });
export const fareRulesQuerySchema = z.object({ fareClassId: id });
