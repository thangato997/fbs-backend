import { describe, expect, it } from 'vitest';
import { CabinClass } from '../../src/database/models/FlightFareClass.model.js';
import { flightSearchSchema } from '../../src/modules/flight/flight-search.schema.js';

function makeValidOneWay() {
  return {
    tripType: 'ONE_WAY' as const,
    segments: [{ origin: 'sgn', destination: 'han', departDate: '2026-12-25' }],
    passengers: { adult: 1, child: 0, infant: 0 },
    cabinClass: CabinClass.ECONOMY,
  };
}

function makeValidRoundTrip() {
  return {
    tripType: 'ROUND_TRIP' as const,
    segments: [
      { origin: 'SGN', destination: 'HAN', departDate: '2026-12-25' },
      { origin: 'HAN', destination: 'SGN', departDate: '2026-12-28' },
    ],
    passengers: { adult: 2, child: 1, infant: 1 },
    cabinClass: CabinClass.ECONOMY,
  };
}

describe('flightSearchSchema', () => {
  it('accepts valid ONE_WAY payload, normalizes IATA codes, and applies defaults', () => {
    const parsed = flightSearchSchema.parse(makeValidOneWay());
    expect(parsed.segments[0]).toEqual({
      origin: 'SGN',
      destination: 'HAN',
      departDate: '2026-12-25',
    });
    expect(parsed.directOnly).toBe(false);
    expect(parsed.sortBy).toBe('PRICE_ASC');
    expect(parsed.page).toBe(0);
    expect(parsed.size).toBe(20);
  });

  it('accepts valid ROUND_TRIP payload including same-day return', () => {
    const payload = makeValidRoundTrip();
    payload.segments[1]!.departDate = '2026-12-25';
    const parsed = flightSearchSchema.parse(payload);
    expect(parsed.tripType).toBe('ROUND_TRIP');
    expect(parsed.segments).toHaveLength(2);
  });

  it('rejects MULTI_CITY in Phase 1', () => {
    const result = flightSearchSchema.safeParse({
      ...makeValidOneWay(),
      tripType: 'MULTI_CITY',
    });
    expect(result.success).toBe(false);
  });

  it('rejects ONE_WAY with more than 1 segment and ROUND_TRIP with 1 segment', () => {
    const oneWayTwoSegs = flightSearchSchema.safeParse({
      ...makeValidOneWay(),
      segments: makeValidRoundTrip().segments,
    });
    expect(oneWayTwoSegs.success).toBe(false);

    const roundTripOneSeg = flightSearchSchema.safeParse({
      ...makeValidRoundTrip(),
      segments: makeValidOneWay().segments,
    });
    expect(roundTripOneSeg.success).toBe(false);
  });

  it('rejects origin === destination', () => {
    const payload = makeValidOneWay();
    payload.segments[0]!.destination = 'SGN';
    const result = flightSearchSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  it('rejects invalid calendar dates like 2026-02-30', () => {
    const payload = makeValidOneWay();
    payload.segments[0]!.departDate = '2026-02-30';
    const result = flightSearchSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  it('enforces ADT >= 1, ADT + CHD <= 9 (BR-03), and INF <= ADT (BR-02)', () => {
    const zeroAdult = flightSearchSchema.safeParse({
      ...makeValidOneWay(),
      passengers: { adult: 0, child: 1, infant: 0 },
    });
    expect(zeroAdult.success).toBe(false);

    const nineExact = flightSearchSchema.safeParse({
      ...makeValidOneWay(),
      passengers: { adult: 5, child: 4, infant: 5 },
    });
    expect(nineExact.success).toBe(true);

    const tenPax = flightSearchSchema.safeParse({
      ...makeValidOneWay(),
      passengers: { adult: 5, child: 5, infant: 0 },
    });
    expect(tenPax.success).toBe(false);

    const tooManyInfants = flightSearchSchema.safeParse({
      ...makeValidOneWay(),
      passengers: { adult: 1, child: 0, infant: 2 },
    });
    expect(tooManyInfants.success).toBe(false);
  });

  it('rejects ROUND_TRIP when return date precedes departure date or airports mismatch', () => {
    const badReturnDate = makeValidRoundTrip();
    badReturnDate.segments[1]!.departDate = '2026-12-24';
    expect(flightSearchSchema.safeParse(badReturnDate).success).toBe(false);

    const badReturnOrigin = makeValidRoundTrip();
    badReturnOrigin.segments[1]!.origin = 'DAD';
    expect(flightSearchSchema.safeParse(badReturnOrigin).success).toBe(false);

    const badReturnDest = makeValidRoundTrip();
    badReturnDest.segments[1]!.destination = 'DAD';
    expect(flightSearchSchema.safeParse(badReturnDest).success).toBe(false);
  });

  it('rejects priceRange where min > max', () => {
    const result = flightSearchSchema.safeParse({
      ...makeValidOneWay(),
      filters: { priceRange: { min: 2000000, max: 1000000 } },
    });
    expect(result.success).toBe(false);
  });
});
