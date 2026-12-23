import { Op } from 'sequelize';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { type Airport, airportRepository } from '../../src/database/index.js';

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

  it.each(['SGN', 'sgn'])('searches by IATA code: %s', async (q) => {
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([airport]);

    const res = await request(app).get(endpoint).query({ q });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual([expectedAirport]);
    expect(res.body.meta.requestId).toBeTruthy();

    expect(findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          [Op.or]: expect.arrayContaining([{ codeIata: { [Op.like]: 'SGN%' } }]),
        }),
        limit: 10,
      }),
    );
  });

  it.each([
    { q: 'hcm', codeIata: 'SGN', cityName: 'Hồ Chí Minh' },
    { q: 'tp. hcm', codeIata: 'SGN', cityName: 'Hồ Chí Minh' },
    { q: '  TP.   HCM  ', codeIata: 'SGN', cityName: 'Hồ Chí Minh' },
    { q: 'da nang', codeIata: 'DAD', cityName: 'Đà Nẵng' },
    { q: 'danang', codeIata: 'DAD', cityName: 'Đà Nẵng' },
    { q: 'da lat', codeIata: 'DLI', cityName: 'Đà Lạt' },
    { q: 'dalat', codeIata: 'DLI', cityName: 'Đà Lạt' },
  ])(
    'supports alias "$q" with exact IATA equality ($codeIata)',
    async ({ q, codeIata, cityName }) => {
      const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([airport]);

      const res = await request(app).get(endpoint).query({ q });

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([expectedAirport]);

      expect(findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            [Op.or]: expect.arrayContaining([
              { codeIata },
              { cityName: { [Op.like]: `%${cityName}%` } },
            ]),
          }),
          replacements: expect.objectContaining({
            aliasIata: codeIata,
            aliasCity: `%${cityName}%`,
          }),
        }),
      );
    },
  );

  it('ranks exact IATA, prefix IATA, city match, airport-name match, then codeIata ASC before LIMIT without interpolating raw input', async () => {
    const rawInput = "SGN'; DROP TABLE airports; --";
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const res = await request(app).get(endpoint).query({ q: rawInput });

    expect(res.status).toBe(200);
    expect(findAll).toHaveBeenCalledTimes(1);

    const callOptions = findAll.mock.calls[0]?.[0];
    expect(callOptions?.limit).toBe(10);
    expect(Array.isArray(callOptions?.order)).toBe(true);

    const order = callOptions?.order as Array<unknown>;
    expect(order).toHaveLength(2);
    const rankOrderItem = order[0] as [{ val: string }, string];
    expect(rankOrderItem[1]).toBe('ASC');
    expect(order[1]).toEqual(['codeIata', 'ASC']);

    const sql = rankOrderItem[0].val;
    expect(sql).toContain('UPPER(code_iata) = :exactIata');
    expect(sql).toContain('UPPER(code_iata) LIKE :prefixIata');
    expect(sql).toContain('city_name LIKE :containsKeyword');
    expect(sql).toContain('airport_name LIKE :containsKeyword');
    expect(sql).not.toContain(rawInput);

    expect(callOptions?.replacements).toEqual({
      exactIata: rawInput.toUpperCase(),
      prefixIata: `${rawInput.toUpperCase()}%`,
      containsKeyword: `%${rawInput}%`,
      aliasIata: null,
      aliasCity: null,
    });
  });

  it('searches by city and airport name', async () => {
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([airport]);

    const res = await request(app).get(endpoint).query({ q: 'Tân Sơn Nhất' });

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

  it.each(['__proto__', 'constructor', 'toString'])(
    'handles prototype-key query safely: %s',
    async (q) => {
      const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

      const res = await request(app).get(endpoint).query({ q });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual([]);
      expect(findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          replacements: expect.objectContaining({
            aliasIata: null,
            aliasCity: null,
          }),
        }),
      );
    },
  );

  it('returns an empty array when no airports match', async () => {
    vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const res = await request(app).get(endpoint).query({ q: 'ZZZ' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual([]);
  });

  it.each(['', '   '])('rejects an empty or whitespace-only query: "%s"', async (q) => {
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const res = await request(app).get(endpoint).query({ q });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(findAll).not.toHaveBeenCalled();
  });

  it('rejects a query longer than 100 characters', async () => {
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const res = await request(app)
      .get(endpoint)
      .query({ q: 'a'.repeat(101) });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(findAll).not.toHaveBeenCalled();
  });

  it('rejects duplicate q query parameters', async () => {
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const res = await request(app).get(`${endpoint}?q=SGN&q=HAN`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(findAll).not.toHaveBeenCalled();
  });

  it('returns localized VI and EN validation error messages', async () => {
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const viRes = await request(app).get(endpoint).set('Accept-Language', 'vi');
    expect(viRes.status).toBe(400);
    expect(viRes.body.error.code).toBe('VALIDATION_FAILED');
    expect(viRes.body.error.message).toBe('Dữ liệu đầu vào không hợp lệ.');

    const enRes = await request(app).get(endpoint).set('Accept-Language', 'en');
    expect(enRes.status).toBe(400);
    expect(enRes.body.error.code).toBe('VALIDATION_FAILED');
    expect(enRes.body.error.message).toBe('Input validation failed.');

    expect(findAll).not.toHaveBeenCalled();
  });

  it('rejects a missing query parameter', async () => {
    const findAll = vi.spyOn(airportRepository, 'findAll').mockResolvedValue([]);

    const res = await request(app).get(endpoint);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(findAll).not.toHaveBeenCalled();
  });
});
