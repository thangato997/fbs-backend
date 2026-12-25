import request from 'supertest';
import { UniqueConstraintError } from 'sequelize';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import {
  Aircraft,
  Airline,
  Airport,
  AuditLog,
  BookingSegment,
  CabinClass,
  Flight,
  FlightFareClass,
  FlightStatus,
  SeatInventory,
  UserRole,
} from '../src/database/models/index.js';
import { sequelize } from '../src/database/sequelize.js';
import { jwtService } from '../src/modules/auth/jwt.service.js';
import { tokenBlacklistService } from '../src/modules/auth/token-blacklist.service.js';

describe('BE-24: Admin Flight Schedule & Catalog APIs (ADM-07)', () => {
  const app = createApp();
  const opsToken = jwtService.signAccessToken({
    id: 201,
    email: 'ops@sanve.vn',
    role: UserRole.OPS_ADMIN,
  });
  const csToken = jwtService.signAccessToken({
    id: 202,
    email: 'cs@sanve.vn',
    role: UserRole.CS_STAFF,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(tokenBlacklistService, 'isBlacklisted').mockResolvedValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('RBAC: CS_STAFF receives 403 FORBIDDEN on admin GET /airlines, /aircrafts, /flights', async () => {
    for (const path of [
      '/api/v1/admin/airlines',
      '/api/v1/admin/aircrafts',
      '/api/v1/admin/flights',
    ]) {
      const res = await request(app).get(path).set('Authorization', `Bearer ${csToken}`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it('GET /api/v1/admin/airlines returns sorted airline catalog for OPS_ADMIN', async () => {
    vi.spyOn(Airline, 'findAll').mockResolvedValue([
      {
        id: 1,
        codeIata: 'VN',
        name: 'Vietnam Airlines',
        logoUrl: 'https://cdn.fbs-web.vn/airlines/vn.png',
        isActive: true,
      } as unknown as Airline,
    ]);

    const res = await request(app)
      .get('/api/v1/admin/airlines?isActive=true')
      .set('Authorization', `Bearer ${opsToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual([
      {
        id: 1,
        codeIata: 'VN',
        name: 'Vietnam Airlines',
        logoUrl: 'https://cdn.fbs-web.vn/airlines/vn.png',
        isActive: true,
      },
    ]);
  });

  it('GET /api/v1/admin/aircrafts returns aircraft list with seatMapConfig', async () => {
    vi.spyOn(Aircraft, 'findAll').mockResolvedValue([
      {
        id: 10,
        airlineId: 1,
        modelName: 'Airbus A321',
        seatCapacity: 184,
        seatMapConfig: { aircraftType: 'A321', exitRows: [15, 26] },
        airline: { codeIata: 'VN', name: 'Vietnam Airlines' },
      } as unknown as Aircraft,
    ]);

    const res = await request(app)
      .get('/api/v1/admin/aircrafts?airlineId=1')
      .set('Authorization', `Bearer ${opsToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data[0]).toMatchObject({
      id: 10,
      airlineId: 1,
      airlineCode: 'VN',
      modelName: 'Airbus A321',
      seatCapacity: 184,
    });
  });

  it('POST /api/v1/admin/flights forbids CS_STAFF with HTTP 403', async () => {
    const res = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${csToken}`)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects duplicate normalized classCode and invalid calendar date 2026-02-31 with 400', async () => {
    const dupClassRes = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 214',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-20T00:00:00Z',
        arrivalTime: '2026-12-20T02:10:00Z',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: ' eco_std ',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 50,
          },
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STD',
            fareFamilyName: 'Eco Standard 2',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 50,
          },
        ],
      });
    expect(dupClassRes.status).toBe(400);
    expect(dupClassRes.body.error.code).toBe('VALIDATION_FAILED');

    const badDateRes = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 214',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-02-20T00:00:00Z',
        arrivalTime: '2026-02-20T02:10:00Z',
        recurrenceDays: [1, 2],
        recurrenceEndDate: '2026-02-31',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 100,
          },
        ],
      });
    expect(badDateRes.status).toBe(400);
    expect(badDateRes.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('AC1: POST /api/v1/admin/flights rejects HTTP 400 when total seatsCapacity exceeds aircraft.seatCapacity', async () => {
    vi.spyOn(Airline, 'findByPk').mockResolvedValue({
      id: 1,
      codeIata: 'VN',
      name: 'Vietnam Airlines',
    } as unknown as Airline);
    vi.spyOn(Aircraft, 'findByPk').mockResolvedValue({
      id: 10,
      airlineId: 1,
      modelName: 'Airbus A321',
      seatCapacity: 184,
      seatMapConfig: {},
    } as unknown as Aircraft);
    vi.spyOn(Airport, 'findByPk').mockImplementation((id) =>
      Promise.resolve({
        id,
        codeIata: id === 1 ? 'SGN' : 'HAN',
        timezone: 'Asia/Ho_Chi_Minh',
      } as unknown as Airport),
    );

    const res = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 214',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-20T00:00:00Z',
        arrivalTime: '2026-12-20T02:10:00Z',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.BUSINESS,
            classCode: 'BUSINESS',
            fareFamilyName: 'Business',
            baseFare: 3500000,
            taxAmount: 250000,
            surcharge: 300000,
            seatsCapacity: 20,
          },
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 170,
          },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('AC2: generates recurring flights respecting airport timezone (+07:00 early morning) and chunks bulkCreate', async () => {
    const sampleSeatMap = {
      aircraftType: 'A321',
      cabins: [
        { cabinClass: 'BUSINESS', rows: [1, 4], columns: ['A', 'C', 'D', 'F'] },
        { cabinClass: 'ECONOMY', rows: [10, 37], columns: ['A', 'B', 'C', 'D', 'E', 'F'] },
      ],
      exitRows: [15, 26],
      extraLegroomRows: [10, 15, 26],
      frontRows: [11, 12, 13],
    };

    vi.spyOn(Airline, 'findByPk').mockResolvedValue({
      id: 1,
      codeIata: 'VN',
      name: 'Vietnam Airlines',
    } as unknown as Airline);
    vi.spyOn(Aircraft, 'findByPk').mockResolvedValue({
      id: 10,
      airlineId: 1,
      modelName: 'Airbus A321',
      seatCapacity: 184,
      seatMapConfig: sampleSeatMap,
    } as unknown as Aircraft);
    vi.spyOn(Airport, 'findByPk').mockImplementation((id) =>
      Promise.resolve({
        id,
        codeIata: id === 1 ? 'SGN' : 'HAN',
        timezone: 'Asia/Ho_Chi_Minh',
      } as unknown as Airport),
    );
    vi.spyOn(Flight, 'findAll')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 501,
          flightNumber: 'VN 214',
          departureTime: new Date('2026-12-21T18:00:00Z'),
          arrivalTime: new Date('2026-12-21T20:10:00Z'),
          status: FlightStatus.ON_TIME,
          delayMinutes: 0,
          airline: { codeIata: 'VN', name: 'Vietnam Airlines' },
          aircraft: { modelName: 'Airbus A321', seatCapacity: 184 },
          departureAirport: { codeIata: 'SGN', timezone: 'Asia/Ho_Chi_Minh' },
          arrivalAirport: { codeIata: 'HAN', timezone: 'Asia/Ho_Chi_Minh' },
          fareClasses: [],
        } as unknown as Flight,
      ]);

    vi.spyOn(sequelize, 'transaction').mockImplementation((async (
      _optionsOrCb: unknown,
      maybeCb?: (t: unknown) => Promise<unknown>,
    ) => {
      const cb = (typeof _optionsOrCb === 'function' ? _optionsOrCb : maybeCb) as (
        t: unknown,
      ) => Promise<unknown>;
      return cb({ LOCK: { UPDATE: 'UPDATE' } });
    }) as never);

    const flightCreateSpy = vi
      .spyOn(Flight, 'create')
      .mockResolvedValue({ id: 501 } as unknown as Flight);
    const fareBulkSpy = vi.spyOn(FlightFareClass, 'bulkCreate').mockResolvedValue([] as never);
    const seatBulkSpy = vi.spyOn(SeatInventory, 'bulkCreate').mockResolvedValue([] as never);
    const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue({} as never);

    const res = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 214',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-22T01:00:00+07:00',
        arrivalTime: '2026-12-22T03:10:00+07:00',
        recurrenceDays: [2],
        recurrenceEndDate: '2026-12-22',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 168,
          },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(flightCreateSpy).toHaveBeenCalledTimes(1);
    expect(flightCreateSpy.mock.calls[0]?.[0]).toMatchObject({
      serviceDate: '2026-12-22',
      schedulePattern: 'T3',
    });
    expect(fareBulkSpy).toHaveBeenCalledTimes(1);
    expect(seatBulkSpy).toHaveBeenCalledTimes(1);
    expect(seatBulkSpy.mock.calls[0]?.[0]).toHaveLength(184);
    expect(auditSpy).toHaveBeenCalledTimes(1);
  });

  it('PATCH /api/v1/admin/flights/:id/status is idempotent for DELAYED and validates merged time range', async () => {
    vi.spyOn(sequelize, 'transaction').mockImplementation((async (
      _optionsOrCb: unknown,
      maybeCb?: (t: unknown) => Promise<unknown>,
    ) => {
      const cb = (typeof _optionsOrCb === 'function' ? _optionsOrCb : maybeCb) as (
        t: unknown,
      ) => Promise<unknown>;
      return cb({ LOCK: { UPDATE: 'UPDATE' } });
    }) as never);

    const mockFlight = {
      id: 10214,
      flightNumber: 'VN 214',
      status: FlightStatus.ON_TIME,
      delayMinutes: 0,
      departureTime: new Date('2026-12-20T00:00:00Z'),
      arrivalTime: new Date('2026-12-20T02:00:00Z'),
      save: vi.fn().mockResolvedValue(undefined),
    };

    vi.spyOn(Flight, 'findByPk').mockResolvedValue(mockFlight as unknown as Flight);
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as never);
    vi.spyOn(BookingSegment, 'findAll').mockResolvedValue([]);

    await request(app)
      .patch('/api/v1/admin/flights/10214/status')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ status: FlightStatus.DELAYED, delayMinutes: 60 });
    expect(mockFlight.departureTime.toISOString()).toBe('2026-12-20T01:00:00.000Z');

    await request(app)
      .patch('/api/v1/admin/flights/10214/status')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ status: FlightStatus.DELAYED, delayMinutes: 60 });
    expect(mockFlight.departureTime.toISOString()).toBe('2026-12-20T01:00:00.000Z');

    const invalidMergeRes = await request(app)
      .patch('/api/v1/admin/flights/10214/status')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        status: FlightStatus.DELAYED,
        delayMinutes: 60,
        newDepartureTime: '2026-12-20T05:00:00Z',
      });
    expect(invalidMergeRes.status).toBe(400);
    expect(invalidMergeRes.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('enforces minimum flight duration > 30 minutes (rejects 30m, accepts 31m)', async () => {
    const res30m = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 214',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-20T00:00:00Z',
        arrivalTime: '2026-12-20T00:30:00Z',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 100,
          },
        ],
      });
    expect(res30m.status).toBe(400);
    expect(res30m.body.error.code).toBe('VALIDATION_FAILED');

    vi.spyOn(Airline, 'findByPk').mockResolvedValue({
      id: 1,
      codeIata: 'VN',
      name: 'Vietnam Airlines',
    } as unknown as Airline);
    vi.spyOn(Aircraft, 'findByPk').mockResolvedValue({
      id: 10,
      airlineId: 1,
      modelName: 'Airbus A321',
      seatCapacity: 184,
      seatMapConfig: {},
    } as unknown as Aircraft);
    vi.spyOn(Airport, 'findByPk').mockImplementation((id) =>
      Promise.resolve({
        id,
        codeIata: id === 1 ? 'SGN' : 'HAN',
        timezone: 'Asia/Ho_Chi_Minh',
      } as unknown as Airport),
    );
    vi.spyOn(Flight, 'findAll')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 700,
          flightNumber: 'VN 214',
          departureTime: new Date('2026-12-20T00:00:00Z'),
          arrivalTime: new Date('2026-12-20T00:31:00Z'),
          status: FlightStatus.ON_TIME,
          delayMinutes: 0,
          airline: { codeIata: 'VN', name: 'Vietnam Airlines' },
          aircraft: { modelName: 'Airbus A321', seatCapacity: 184 },
          departureAirport: { codeIata: 'SGN', timezone: 'Asia/Ho_Chi_Minh' },
          arrivalAirport: { codeIata: 'HAN', timezone: 'Asia/Ho_Chi_Minh' },
          fareClasses: [],
        } as unknown as Flight,
      ]);
    vi.spyOn(sequelize, 'transaction').mockImplementation((async (
      _optionsOrCb: unknown,
      maybeCb?: (t: unknown) => Promise<unknown>,
    ) => {
      const cb = (typeof _optionsOrCb === 'function' ? _optionsOrCb : maybeCb) as (
        t: unknown,
      ) => Promise<unknown>;
      return cb({ LOCK: { UPDATE: 'UPDATE' } });
    }) as never);
    vi.spyOn(Flight, 'create').mockResolvedValue({ id: 700 } as unknown as Flight);
    vi.spyOn(FlightFareClass, 'bulkCreate').mockResolvedValue([] as never);
    vi.spyOn(SeatInventory, 'bulkCreate').mockResolvedValue([] as never);
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as never);

    const res31m = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 214',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-20T00:00:00Z',
        arrivalTime: '2026-12-20T00:31:00Z',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 100,
          },
        ],
      });
    expect(res31m.status).toBe(201);
  });

  it('GET /api/v1/admin/flights returns persisted schedulePattern from DB', async () => {
    vi.spyOn(Flight, 'findAndCountAll').mockResolvedValue({
      count: 1,
      rows: [
        {
          id: 900,
          flightNumber: 'VN 300',
          schedulePattern: 'T2–CN',
          departureTime: new Date('2026-12-21T00:00:00Z'),
          arrivalTime: new Date('2026-12-21T02:10:00Z'),
          status: FlightStatus.ON_TIME,
          delayMinutes: 0,
          airline: { codeIata: 'VN', name: 'Vietnam Airlines' },
          aircraft: { modelName: 'Airbus A321', seatCapacity: 184 },
          departureAirport: { codeIata: 'SGN', timezone: 'Asia/Ho_Chi_Minh' },
          arrivalAirport: { codeIata: 'HAN', timezone: 'Asia/Ho_Chi_Minh' },
          fareClasses: [],
        } as unknown as Flight,
      ],
    } as never);
    vi.spyOn(Flight, 'findAll').mockResolvedValue([]);

    const res = await request(app)
      .get('/api/v1/admin/flights?page=0&size=20')
      .set('Authorization', `Bearer ${opsToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.items[0].schedulePattern).toBe('T2–CN');
  });

  it('rejects invalid seatMapConfig.cabinClass with 400 VALIDATION_FAILED', async () => {
    vi.spyOn(Airline, 'findByPk').mockResolvedValue({
      id: 1,
      codeIata: 'VN',
      name: 'Vietnam Airlines',
    } as unknown as Airline);
    vi.spyOn(Aircraft, 'findByPk').mockResolvedValue({
      id: 10,
      airlineId: 1,
      modelName: 'Airbus A321',
      seatCapacity: 184,
      seatMapConfig: {
        cabins: [{ cabinClass: 'ECONOMY_EXTRA', rows: [1, 1], columns: ['A'] }],
      },
    } as unknown as Aircraft);
    vi.spyOn(Airport, 'findByPk').mockImplementation((id) =>
      Promise.resolve({
        id,
        codeIata: id === 1 ? 'SGN' : 'HAN',
        timezone: 'Asia/Ho_Chi_Minh',
      } as unknown as Airport),
    );

    const res = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 500',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-20T00:00:00Z',
        arrivalTime: '2026-12-20T02:10:00Z',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 100,
          },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(
      res.body.error.details.some((detail: { field: string }) =>
        detail.field.includes('seatMapConfig.cabins.0.cabinClass'),
      ),
    ).toBe(true);
  });

  it('maps DB unique constraint on flight_number + service_date to 400 VALIDATION_FAILED', async () => {
    vi.spyOn(Airline, 'findByPk').mockResolvedValue({
      id: 1,
      codeIata: 'VN',
      name: 'Vietnam Airlines',
    } as unknown as Airline);
    vi.spyOn(Aircraft, 'findByPk').mockResolvedValue({
      id: 10,
      airlineId: 1,
      modelName: 'Airbus A321',
      seatCapacity: 184,
      seatMapConfig: {},
    } as unknown as Aircraft);
    vi.spyOn(Airport, 'findByPk').mockImplementation((id) =>
      Promise.resolve({
        id,
        codeIata: id === 1 ? 'SGN' : 'HAN',
        timezone: 'Asia/Ho_Chi_Minh',
      } as unknown as Airport),
    );
    vi.spyOn(Flight, 'findAll').mockResolvedValueOnce([]);
    vi.spyOn(sequelize, 'transaction').mockImplementation((async (
      _optionsOrCb: unknown,
      maybeCb?: (t: unknown) => Promise<unknown>,
    ) => {
      const cb = (typeof _optionsOrCb === 'function' ? _optionsOrCb : maybeCb) as (
        t: unknown,
      ) => Promise<unknown>;
      return cb({ LOCK: { UPDATE: 'UPDATE' } });
    }) as never);
    vi.spyOn(Flight, 'create').mockRejectedValueOnce(
      new UniqueConstraintError({ fields: { flightNumber: 'VN 600' } }),
    );

    const res = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 600',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-20T00:00:00Z',
        arrivalTime: '2026-12-20T02:10:00Z',
        fareClassAllocations: [
          {
            cabinClass: CabinClass.ECONOMY,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            baseFare: 1450000,
            taxAmount: 150000,
            surcharge: 200000,
            seatsCapacity: 100,
          },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details[0].field).toBe('flightNumber');
  });
});
