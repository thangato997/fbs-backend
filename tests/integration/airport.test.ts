
import { Op } from 'sequelize';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  type Airport,
  airportRepository,
} from '../../src/database/index.js';

describe('Airport autocomplete (BE-06)', () => {
  const app = createApp();
  const endpoint = '/api/v1/public/airports';

  const airport = {
    id: 1,
    codeIata: 'SGN',
    cityName: 'TP. Hồ Chí Minh',
    airportName: 'Sân bay Quốc tế Tân Sơn Nhất',
    countryCode: 'VN',
    timezone: 'Asia/Ho_Chi_Minh',
  } as unknown as Airport;

  const expectedAirport = {
    id: 1,
    codeIata: 'SGN',
    cityName: 'TP. Hồ Chí Minh',
    airportName: 'Sân bay Quốc tế Tân Sơn Nhất',
    countryCode: 'VN',
    timezone: 'Asia/Ho_Chi_Minh',
    timezoneLabel: 'GMT+7',
    displayLabel: 'TP.HCM (SGN)',
    isDomestic: true,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['SGN', 'sgn'])(
    'searches by IATA code: %s',
    async (q) => {
      const findAll = vi
        .spyOn(airportRepository, 'findAll')
        .mockResolvedValue([airport]);

      const res = await request(app).get(endpoint).query({ q });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual([expectedAirport]);
      expect(res.body.meta.requestId).toBeTruthy();

      expect(findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            [Op.or]: expect.arrayContaining([
              { codeIata: { [Op.like]: 'SGN%' } },
            ]),
          }),
        }),
      );
    },
  );

  it('supports the HCM city alias', async () => {
    const findAll = vi
      .spyOn(airportRepository, 'findAll')
      .mockResolvedValue([airport]);

    const res = await request(app)
      .get(endpoint)
      .query({ q: 'hcm' });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([expectedAirport]);

    expect(findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          [Op.or]: expect.arrayContaining([
            { codeIata: { [Op.like]: 'SGN%' } },
            { cityName: { [Op.like]: '%Hồ Chí Minh%' } },
          ]),
        }),
      }),
    );
  });

  it('searches by city and airport name', async () => {
    const findAll = vi
      .spyOn(airportRepository, 'findAll')
      .mockResolvedValue([airport]);

    const res = await request(app)
      .get(endpoint)
      .query({ q: 'Tân Sơn Nhất' });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([expectedAirport]);

    expect(findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          [Op.or]: expect.arrayContaining([
            { cityName: { [Op.like]: '%Tân Sơn Nhất%' } },
            { airportName: { [Op.like]: '%Tân Sơn Nhất%' } },
          ]),
        }),
      }),
    );
  });

  it('returns an empty array when no airports match', async () => {
    vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const res = await request(app)
      .get(endpoint)
      .query({ q: 'ZZZ' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual([]);
  });

  it.each(['', '   '])(
    'rejects an empty or whitespace-only query: "%s"',
    async (q) => {
      const findAll = vi
        .spyOn(airportRepository, 'findAll')
        .mockResolvedValue([]);

      const res = await request(app).get(endpoint).query({ q });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(findAll).not.toHaveBeenCalled();
    },
  );

  it('rejects a missing query parameter', async () => {
    const findAll = vi
      .spyOn(airportRepository, 'findAll')
      .mockResolvedValue([]);

    const res = await request(app).get(endpoint);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(findAll).not.toHaveBeenCalled();
  });
});
