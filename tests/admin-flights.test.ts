import request from 'supertest';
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

describe('BE-24: Admin Flight Schedule & Catalog APIs (ADM-07)', () => {
  const app = createApp();
  const opsToken = jwtService.signAccessToken({
    sub: 201,
    email: 'ops@sanve.vn',
    role: UserRole.OPS_ADMIN,
  });
  const csToken = jwtService.signAccessToken({
    sub: 202,
    email: 'cs@sanve.vn',
    role: UserRole.CS_STAFF,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('GET /api/v1/admin/airlines returns sorted airline catalog', async () => {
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
      .set('Authorization', `Bearer ${csToken}`);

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
            seatsCapacity: 170, // 20 + 170 = 190 > 184
          },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('AC2: POST /api/v1/admin/flights creates recurring flights and generates full seat_inventories from seatMapConfig', async () => {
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

    vi.spyOn(sequelize, 'transaction').mockImplementation((async (
      _optionsOrCb: unknown,
      maybeCb?: (t: unknown) => Promise<unknown>,
    ) => {
      const cb = (typeof _optionsOrCb === 'function' ? _optionsOrCb : maybeCb) as (
        t: unknown,
      ) => Promise<unknown>;
      return cb({ LOCK: { UPDATE: 'UPDATE' } });
    }) as never);

    let nextId = 500;
    vi.spyOn(Flight, 'create').mockImplementation((async () => {
      nextId += 1;
      return { id: nextId } as unknown as Flight;
    }) as never);

    const fareBulkSpy = vi.spyOn(FlightFareClass, 'bulkCreate').mockResolvedValue([] as never);
    const seatBulkSpy = vi.spyOn(SeatInventory, 'bulkCreate').mockResolvedValue([] as never);
    const auditSpy = vi.spyOn(AuditLog, 'create').mockResolvedValue({} as never);

    vi.spyOn(Flight, 'findAll').mockResolvedValue([
      {
        id: 501,
        flightNumber: 'VN 214',
        departureTime: new Date('2026-12-21T00:00:00Z'), // Thứ 2
        arrivalTime: new Date('2026-12-21T02:10:00Z'),
        status: FlightStatus.ON_TIME,
        delayMinutes: 0,
        airline: { codeIata: 'VN', name: 'Vietnam Airlines' },
        aircraft: { modelName: 'Airbus A321', seatCapacity: 184 },
        departureAirport: { codeIata: 'SGN', timezone: 'Asia/Ho_Chi_Minh' },
        arrivalAirport: { codeIata: 'HAN', timezone: 'Asia/Ho_Chi_Minh' },
        fareClasses: [
          {
            id: 901,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            cabinClass: CabinClass.ECONOMY,
            seatsCapacity: 168,
            seatsAvailable: 168,
          },
        ],
      } as unknown as Flight,
      {
        id: 502,
        flightNumber: 'VN 214',
        departureTime: new Date('2026-12-23T00:00:00Z'), // Thứ 4
        arrivalTime: new Date('2026-12-23T02:10:00Z'),
        status: FlightStatus.ON_TIME,
        delayMinutes: 0,
        airline: { codeIata: 'VN', name: 'Vietnam Airlines' },
        aircraft: { modelName: 'Airbus A321', seatCapacity: 184 },
        departureAirport: { codeIata: 'SGN', timezone: 'Asia/Ho_Chi_Minh' },
        arrivalAirport: { codeIata: 'HAN', timezone: 'Asia/Ho_Chi_Minh' },
        fareClasses: [
          {
            id: 902,
            classCode: 'ECO_STANDARD',
            fareFamilyName: 'Eco Standard',
            cabinClass: CabinClass.ECONOMY,
            seatsCapacity: 168,
            seatsAvailable: 168,
          },
        ],
      } as unknown as Flight,
    ]);

    const res = await request(app)
      .post('/api/v1/admin/flights')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        flightNumber: 'VN 214',
        airlineId: 1,
        aircraftId: 10,
        departureAirportId: 1,
        arrivalAirportId: 2,
        departureTime: '2026-12-21T00:00:00Z',
        arrivalTime: '2026-12-21T02:10:00Z',
        recurrenceDays: [1, 3], // Thứ 2 & Thứ 4
        recurrenceEndDate: '2026-12-24',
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
    expect(res.body.data).toHaveLength(2);
    expect(fareBulkSpy).toHaveBeenCalledTimes(2);
    expect(seatBulkSpy).toHaveBeenCalledTimes(2);
    // 4*4 (Business) + 28*6 (Economy) = 184 ghế được sinh tự động cho mỗi chuyến
    expect(seatBulkSpy.mock.calls[0]?.[0]).toHaveLength(184);
    expect(auditSpy).toHaveBeenCalledTimes(1);
  });

  it('PATCH /api/v1/admin/flights/:id/status updates DELAYED status and sets suggestIropsNotification when >= 240 mins', async () => {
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
      arrivalTime: new Date('2026-12-20T02:10:00Z'),
      save: vi.fn().mockResolvedValue(undefined),
    };

    vi.spyOn(Flight, 'findByPk').mockResolvedValue(mockFlight as unknown as Flight);
    vi.spyOn(AuditLog, 'create').mockResolvedValue({} as never);
    vi.spyOn(BookingSegment, 'findAll').mockResolvedValue([]);

    const res = await request(app)
      .patch('/api/v1/admin/flights/10214/status')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        status: FlightStatus.DELAYED,
        delayMinutes: 270,
        reason: 'Thời tiết xấu tại sân bay Nội Bài',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual({
      flightId: 10214,
      flightNumber: 'VN 214',
      status: 'DELAYED',
      delayMinutes: 270,
      affectedTicketedPassengersCount: 0,
      suggestIropsNotification: true,
    });
  });
});
