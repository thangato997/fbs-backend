import { z } from 'zod';

export const searchAirportsQuerySchema = z.object({
  q: z
    .string({ required_error: 'Search query q is required' })
    .trim()
    .min(1, 'Search query q must be at least 1 character')
    .max(100, 'Search query q must be at most 100 characters'),
});

export type SearchAirportsQuery = z.infer<typeof searchAirportsQuerySchema>;
