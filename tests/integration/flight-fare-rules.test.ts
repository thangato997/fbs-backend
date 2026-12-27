import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { CabinClass, type FlightFareClass } from '../../src/database/models/FlightFareClass.model.js';
import { flightFareClassRepository } from '../../src/database/repositories/flight.repositories.js';
import { loadMvpPricingConfigFromEnv } from '../../src/modules/flight/flight-pricing.config.js';

const route = '/api/v1/public/flights';
const fare = {
  id: 20, flightId: 10, classCode: 'ECO', fareFamilyName: 'Eco Standard',
  cabinClass: CabinClass.ECONOMY, carryOnKg: 7, checkedBaggageKg: 0,
  refundable: true, refundFee: '300000.00', exchangeable: true, exchangeFee: '0.00',
} as FlightFareClass;
const otherFare = { ...fare, id: 21, flightId: 11 } as FlightFareClass;

describe('GET flight fare rules', () => {
  let app: ReturnType<typeof createApp>;
  let find: ReturnType<typeof setupRepository>;

  function setupRepository() {
    return vi.spyOn(flightFareClassRepository, 'findOne').mockImplementation(async (where) => {
      const pair = where as Partial<Pick<FlightFareClass, 'id' | 'flightId'>>;
      return [fare, otherFare].find((row) => row.id === pair.id && row.flightId === pair.flightId) ?? null;
    });
  }

  beforeEach(() => {
    vi.stubEnv('FLIGHT_MVP_SERVICE_FEE_VND', '0');
    app = createApp({ flightPricingConfig: loadMvpPricingConfigFromEnv(process.env) });
    find = setupRepository();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    { language: 'vi', titles: ['Hành lý', 'Hoàn vé', 'Đổi vé'], refund: 'Phí hoàn vé', exchange: 'Không mất phí', difference: 'chênh lệch', checked: 'Không bao gồm' },
    { language: 'en', titles: ['Baggage', 'Refunds', 'Exchanges'], refund: 'refund fee', exchange: 'No exchange fee', difference: 'difference', checked: 'No checked' },
    { language: undefined, titles: ['Hành lý', 'Hoàn vé', 'Đổi vé'], refund: 'Phí hoàn vé', exchange: 'Không mất phí', difference: 'chênh lệch', checked: 'Không bao gồm' },
  ])('returns readable rules for $language', async ({ language, titles, refund, exchange, difference, checked }) => {
    const call = request(app).get(`${route}/10/fare-rules?fareClassId=20`);
    if (language) call.set('Accept-Language', language);
    const { body } = await call.expect(200);

    expect(body).toMatchObject({
      success: true,
      meta: { requestId: expect.any(String), timestamp: expect.any(String) },
      data: {
        flightId: 10, fareClassId: 20, classCode: 'ECO', fareFamilyName: 'Eco Standard',
        cabinClass: CabinClass.ECONOMY,
        baggage: { carryOnKg: 7, checkedBaggageKg: 0, checkedBaggageNote: expect.stringContaining(checked) },
        refundPolicy: { feeBefore24h: 300000, feeWithin24h: 300000, summaryText: expect.stringContaining(refund) },
        exchangePolicy: {
          feeBeforeFlight: 0, minimumHoursBeforeDeparture: 3,
          summaryText: expect.stringContaining(exchange), fareDifferenceRule: expect.stringContaining(difference),
        },
        localizedSections: [
          { title: titles[0], rules: [expect.any(String), expect.stringContaining(checked)] },
          { title: titles[1], rules: [expect.stringContaining(refund)] },
          { title: titles[2], rules: [expect.stringContaining(exchange)] },
        ],
      },
    });
  });

  it.each([
    { flightId: 99, fareClassId: 20, reason: 'missing flight' },
    { flightId: 10, fareClassId: 99, reason: 'missing fare' },
    { flightId: 10, fareClassId: 21, reason: 'fare on another flight' },
  ])('returns NOT_FOUND for $reason', async ({ flightId, fareClassId }) => {
    const { body } = await request(app).get(`${route}/${flightId}/fare-rules?fareClassId=${fareClassId}`).expect(404);

    expect(body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect(find).toHaveBeenCalledExactlyOnceWith({ id: fareClassId, flightId });
  });

  it.each([
    '/fare-rules?fareClassId=20',
    '/10/fare-rules',
    '/10/fare-rules?fareClassId=',
    '/10/fare-rules?fareClassId=20&fareClassId=20',
    '/10/fare-rules?fareClassId=1.5',
    '/10/fare-rules?fareClassId=9007199254740992',
    '/bad/fare-rules?fareClassId=20',
    '/1.5/fare-rules?fareClassId=20',
    '/9007199254740992/fare-rules?fareClassId=20',
  ])('rejects %s before lookup', async (path) => {
    const { body } = await request(app).get(route + path).expect(400);

    expect(body).toMatchObject({ success: false, error: { code: 'VALIDATION_FAILED' } });
    expect(find).not.toHaveBeenCalled();
  });
});
