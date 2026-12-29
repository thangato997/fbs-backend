import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import {
  Aircraft,
  Airline,
  Airport,
  CabinClass,
  Flight,
  FlightFareClass,
  FlightStatus,
  User,
  UserRole,
  UserStatus,
} from '../../src/database/index.js';
import { sequelize } from '../../src/database/sequelize.js';
import { jwtService } from '../../src/modules/auth/jwt.service.js';

// Real MySQL 8 + Redis run. Enable with RUN_DB_TESTS=1 against a disposable database
// whose name contains "test" (never the development database).
const runDbTests = process.env.RUN_DB_TESTS === '1';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

interface BookingResult {
  status: number;
  body: {
    success: boolean;
    data?: { pnrCode: string; status: string };
    error?: { code: string };
  };
}

describe.skipIf(!runDbTests)('POST /api/v1/public/bookings against MySQL (BE-10)', () => {
  const app = createApp();
  const createdKeys: string[] = [];
  let flightId: number;
  let fareClassId: number;
  let repriceToken: string;
  let testUserId: number;
  let otherUserId: number;
  let testUserToken: string;
  let otherUserToken: string;

  function bookingBody(): Record<string, unknown> {
    return {
      repriceToken,
      contact: { fullName: 'Nguyen Van An', email: 'an.nguyen@email.com', phone: '0909888684' },
      segments: [{ flightId, fareClassId }],
      passengers: [
        {
          tempId: 'pax_1',
          type: 'ADT',
          title: 'MR',
          lastName: 'NGUYEN',
          firstName: 'VAN AN',
          dob: '1995-08-15',
          nationality: 'VN',
        },
      ],
    };
  }

  function postBooking(idempotencyKey: string, bearerToken?: string): Promise<BookingResult> {
    const req = request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', idempotencyKey);
    if (bearerToken) {
      req.set('Authorization', `Bearer ${bearerToken}`);
    }
    return req.send(bookingBody()) as unknown as Promise<BookingResult>;
  }

  async function setSeatsAvailable(seats: number): Promise<void> {
    await sequelize.query(
      'UPDATE flight_fare_classes SET seats_available = :seats WHERE id = :id',
      { replacements: { seats, id: fareClassId } },
    );
  }

  async function seatsAvailable(): Promise<number> {
    const rows = await sequelize.query<{ seats_available: number }>(
      'SELECT seats_available FROM flight_fare_classes WHERE id = :id',
      { replacements: { id: fareClassId }, type: QueryTypes.SELECT },
    );
    return Number(rows[0]?.seats_available);
  }

  async function countBookingsForKeys(keys: string[]): Promise<number> {
    const rows = await sequelize.query<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM bookings WHERE idempotency_key IN (:keys)',
      { replacements: { keys }, type: QueryTypes.SELECT },
    );
    return Number(rows[0]?.total);
  }

  beforeAll(async () => {
    if (!env.DB_NAME.includes('test')) {
      throw new Error(`Refusing to run destructive DB tests on database "${env.DB_NAME}"`);
    }

    const [airline, aircraft, departureAirport, arrivalAirport] = await Promise.all([
      Airline.findOne(),
      Aircraft.findOne(),
      Airport.findOne({ where: { codeIata: 'SGN' } }),
      Airport.findOne({ where: { codeIata: 'HAN' } }),
    ]);
    if (!airline || !aircraft || !departureAirport || !arrivalAirport) {
      throw new Error('Run migrations and seeders 0001-0002 before the MySQL booking tests');
    }

    const departureTime = new Date(Math.ceil((Date.now() + 10 * DAY_MS) / HOUR_MS) * HOUR_MS);
    const flight = await Flight.create({
      flightNumber: `TB${Math.floor(Math.random() * 900 + 100)}`,
      airlineId: airline.id,
      aircraftId: aircraft.id,
      departureAirportId: departureAirport.id,
      arrivalAirportId: arrivalAirport.id,
      departureTime,
      arrivalTime: new Date(departureTime.getTime() + 2 * HOUR_MS),
      serviceDate: departureTime.toISOString().slice(0, 10),
      status: FlightStatus.ON_TIME,
    });
    flightId = Number(flight.id);

    const fareClass = await FlightFareClass.create({
      flightId,
      cabinClass: CabinClass.ECONOMY,
      classCode: 'ECO_STD',
      fareFamilyName: 'Eco Standard',
      baseFare: '1450000.00',
      taxAmount: '440000.00',
      surcharge: '140000.00',
      seatsCapacity: 10,
      seatsAvailable: 2,
      version: 0,
    });
    fareClassId = Number(fareClass.id);

    // Obtain a real repriceToken through the BE-09 endpoint: a quotedTotalAmount of 0 always
    // triggers PRICE_CHANGED, whose repriceChange carries the freshly signed token.
    const reprice = await request(app)
      .post('/api/v1/public/flights/reprice')
      .send({
        selectedSegments: [{ flightId, fareClassId, quotedTotalAmount: 0 }],
        passengers: { adult: 1, child: 0, infant: 0 },
      });
    expect(reprice.status).toBe(409);
    repriceToken = reprice.body.error.repriceChange.newRepriceToken as string;

    const suffix = randomUUID().slice(0, 8);
    const user1 = await User.create({
      email: `be10-test-1-${suffix}@example.com`,
      passwordHash: 'not-used-in-jwt-test',
      fullName: 'BE10 Test Member 1',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
    });
    const user2 = await User.create({
      email: `be10-test-2-${suffix}@example.com`,
      passwordHash: 'not-used-in-jwt-test',
      fullName: 'BE10 Test Member 2',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
    });
    testUserId = Number(user1.id);
    otherUserId = Number(user2.id);
    testUserToken = jwtService.signAccessToken({
      id: testUserId,
      email: user1.email,
      role: UserRole.MEMBER,
    });
    otherUserToken = jwtService.signAccessToken({
      id: otherUserId,
      email: user2.email,
      role: UserRole.MEMBER,
    });
  }, 60_000);

  afterAll(async () => {
    if (createdKeys.length > 0) {
      const replacements = { keys: createdKeys };
      await sequelize.query(
        `DELETE FROM audit_logs WHERE entity_name = 'bookings'
           AND entity_id IN (SELECT id FROM bookings WHERE idempotency_key IN (:keys))`,
        { replacements },
      );
      await sequelize.query(
        'DELETE FROM booking_passengers WHERE booking_id IN (SELECT id FROM bookings WHERE idempotency_key IN (:keys))',
        { replacements },
      );
      await sequelize.query(
        'DELETE FROM booking_segments WHERE booking_id IN (SELECT id FROM bookings WHERE idempotency_key IN (:keys))',
        { replacements },
      );
      await sequelize.query('DELETE FROM bookings WHERE idempotency_key IN (:keys)', {
        replacements,
      });
    }
    if (fareClassId) {
      await FlightFareClass.destroy({ where: { id: fareClassId } });
    }
    if (flightId) {
      await Flight.destroy({ where: { id: flightId } });
    }
    if (testUserId) {
      await User.destroy({ where: { id: testUserId } });
    }
    if (otherUserId) {
      await User.destroy({ where: { id: otherUserId } });
    }
  }, 60_000);

  it('lets exactly one of two concurrent requests take the last seat', async () => {
    await setSeatsAvailable(1);
    const keys = [randomUUID(), randomUUID()];
    createdKeys.push(...keys);

    const results = await Promise.all(keys.map((key) => postBooking(key)));

    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const loser = results.find((result) => result.status === 409);
    expect(loser?.body.error?.code).toBe('OUT_OF_SEATS');
    expect(await countBookingsForKeys(keys)).toBe(1);
    expect(await seatsAvailable()).toBe(0);
  }, 60_000);

  it('creates one booking and decrements seats once for two concurrent requests with the same Idempotency-Key', async () => {
    await setSeatsAvailable(2);
    const key = randomUUID();
    createdKeys.push(key);

    const results = await Promise.all([postBooking(key), postBooking(key)]);

    const successes = results.filter((result) => result.status === 201);
    expect(successes.length).toBeGreaterThanOrEqual(1);
    expect(new Set(successes.map((result) => result.body.data?.pnrCode)).size).toBe(1);
    for (const result of results.filter((item) => item.status !== 201)) {
      expect(result.status).toBe(409);
      expect(result.body.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    }
    expect(await countBookingsForKeys([key])).toBe(1);
    expect(await seatsAvailable()).toBe(1);
  }, 60_000);

  it('replays Idempotency-Key for the same authenticated member and rejects another member (BIGINT string userId)', async () => {
    await setSeatsAvailable(2);
    const key = randomUUID();
    createdKeys.push(key);

    const first = await postBooking(key, testUserToken);
    expect(first.status).toBe(201);

    const replay = await postBooking(key, testUserToken);
    expect(replay.status).toBe(201);
    expect(replay.body.data?.pnrCode).toBe(first.body.data?.pnrCode);

    const other = await postBooking(key, otherUserToken);
    expect(other.status).toBe(409);
    expect(other.body.error?.code).toBe('IDEMPOTENCY_CONFLICT');

    expect(await countBookingsForKeys([key])).toBe(1);
    expect(await seatsAvailable()).toBe(1);
  }, 60_000);
});
