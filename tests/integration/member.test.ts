import { UniqueConstraintError } from 'sequelize';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  type Booking,
  BookingStatus,
  bookingRepository,
  DocumentType,
  PassengerGender,
  SavedPassenger,
  savedPassengerRepository,
  type User,
  UserRole,
  UserStatus,
  userRepository,
} from '../../src/database/index.js';
import { jwtService } from '../../src/modules/auth/jwt.service.js';
import { tokenBlacklistService } from '../../src/modules/auth/token-blacklist.service.js';

interface MockUserRecord {
  id: number;
  email: string;
  phone: string | null;
  passwordHash: string;
  fullName: string;
  role: UserRole;
  status: UserStatus;
  failedAttempts: number;
  lockedUntil: Date | null;
  loyaltyPoints: number;
  createdAt: Date;
  updatedAt: Date;
}

interface MockSegmentRecord {
  id: number;
  bookingId: number;
  segmentOrder: number;
  flightId: number;
  fareClassId: number;
  flight: {
    id: number;
    flightNumber: string;
    departureTime: Date;
    arrivalTime: Date;
    airline: { codeIata: string };
    departureAirport: { codeIata: string; timezone: string };
    arrivalAirport: { codeIata: string; timezone: string };
  };
}

interface MockBookingRecord {
  id: number;
  userId: number;
  bookingCode: string;
  status: BookingStatus;
  grandTotal: string;
  currency: string;
  ttlExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  segments: MockSegmentRecord[];
  passengers: Array<{ id: number }>;
}

const VALID_PASSPORT = '2035-05-20';

function isoDateYearsAgo(years: number): string {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate()),
  )
    .toISOString()
    .slice(0, 10);
}

function makeBooking(overrides: Partial<MockBookingRecord> = {}): MockBookingRecord {
  const departureTime = new Date('2026-12-10T00:00:00.000Z');
  return {
    id: 90012,
    userId: 1,
    bookingCode: 'VX8K9P',
    status: BookingStatus.TICKETED,
    grandTotal: '2265000.00',
    currency: 'VND',
    ttlExpiresAt: new Date('2026-12-01T00:15:00.000Z'),
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    segments: [
      {
        id: 1,
        bookingId: 90012,
        segmentOrder: 1,
        flightId: 301,
        fareClassId: 401,
        flight: {
          id: 301,
          flightNumber: 'VN214',
          departureTime,
          arrivalTime: new Date('2026-12-10T02:00:00.000Z'),
          airline: { codeIata: 'VN' },
          departureAirport: { codeIata: 'SGN', timezone: 'Asia/Ho_Chi_Minh' },
          arrivalAirport: { codeIata: 'HAN', timezone: 'Asia/Ho_Chi_Minh' },
        },
      },
    ],
    passengers: [{ id: 1 }, { id: 2 }],
    ...overrides,
  };
}

describe('Member profile, saved passengers and booking history (BE-19)', () => {
  const app = createApp();
  let users: MockUserRecord[] = [];
  let savedPassengers: SavedPassenger[] = [];
  let nextSavedPassengerId = 1;
  let nextUserId = 1;

  beforeEach(() => {
    vi.restoreAllMocks();
    users = [];
    savedPassengers = [];
    nextSavedPassengerId = 1;
    nextUserId = 1;

    vi.spyOn(tokenBlacklistService, 'isBlacklisted').mockResolvedValue(false);
    vi.spyOn(userRepository, 'findById').mockImplementation(async (id) => {
      return (users.find((user) => user.id === Number(id)) as unknown as User) ?? null;
    });
    vi.spyOn(userRepository, 'updateWhere').mockImplementation(async (values, where) => {
      const target = users.find((user) => user.id === Number((where as { id?: number }).id));
      if (!target) {
        return 0;
      }
      Object.assign(target, values);
      return 1;
    });

    vi.spyOn(savedPassengerRepository, 'findByUserId').mockImplementation(async (userId) => {
      return savedPassengers
        .filter((passenger) => Number(passenger.userId) === Number(userId))
        .sort((a, b) => Number(a.id) - Number(b.id));
    });
    vi.spyOn(savedPassengerRepository, 'create').mockImplementation(async (values) => {
      const built = SavedPassenger.build({
        id: nextSavedPassengerId++,
        userId: Number(values.userId),
        title: values.title,
        lastName: values.lastName,
        firstName: values.firstName,
        gender: values.gender,
        dob: values.dob,
        nationality: values.nationality ?? 'VN',
        documentType: values.documentType ?? DocumentType.PASSPORT,
        documentNumber: values.documentNumber ?? null,
        passportExpiry: values.passportExpiry ?? null,
        loyaltyCardNumber: values.loyaltyCardNumber ?? null,
        createdAt: new Date('2026-01-20T00:00:00.000Z'),
      });
      savedPassengers.push(built);
      return built;
    });
    vi.spyOn(savedPassengerRepository, 'deleteWhere').mockImplementation(async (where) => {
      const filter = where as { id?: number; userId?: number };
      const index = savedPassengers.findIndex(
        (passenger) =>
          Number(passenger.id) === Number(filter.id) &&
          Number(passenger.userId) === Number(filter.userId),
      );
      if (index === -1) {
        return 0;
      }
      savedPassengers.splice(index, 1);
      return 1;
    });

    vi.spyOn(bookingRepository, 'countMemberBookingTabs').mockResolvedValue({
      UPCOMING: 0,
      COMPLETED: 0,
      CANCELLED: 0,
    });
    vi.spyOn(bookingRepository, 'findAll').mockResolvedValue([]);
  });

  function seedUser(overrides: Partial<MockUserRecord> = {}): MockUserRecord {
    const user: MockUserRecord = {
      id: nextUserId++,
      email: `member${nextUserId}@sanve.vn`,
      phone: '0909888684',
      passwordHash: 'unused-in-member-tests',
      fullName: 'Nguyễn Văn An',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      failedAttempts: 0,
      lockedUntil: null,
      loyaltyPoints: 2450,
      createdAt: new Date('2026-01-15T08:00:00.000Z'),
      updatedAt: new Date('2026-01-15T08:00:00.000Z'),
      ...overrides,
    };
    users.push(user);
    return user;
  }

  function bearerToken(user: Pick<MockUserRecord, 'id' | 'email' | 'role'>): string {
    return jwtService.signAccessToken({
      id: user.id,
      email: user.email,
      role: user.role,
    });
  }

  function validPassengerBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      title: 'MR',
      lastName: 'NGUYEN',
      firstName: 'VAN AN',
      gender: PassengerGender.MALE,
      dob: '1995-08-15',
      nationality: 'VN',
      documentType: DocumentType.PASSPORT,
      documentNumber: 'C9812345',
      passportExpiry: VALID_PASSPORT,
      loyaltyCardNumber: 'VN90123456',
      ...overrides,
    };
  }

  describe('GET/PUT /api/v1/member/profile', () => {
    it('returns the authenticated member profile, derived loyalty tier, and contract counts', async () => {
      const user = seedUser();

      const res = await request(app)
        .get('/api/v1/member/profile')
        .set('Authorization', `Bearer ${bearerToken(user)}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual({
        id: user.id,
        email: user.email,
        phone: user.phone,
        fullName: user.fullName,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
        loyaltyTier: 'Hạng Vàng',
        loyaltyPoints: 2450,
        activePriceAlertsCount: 0,
        availableVouchersCount: 0,
        createdAt: '2026-01-15T08:00:00.000Z',
      });
      expect(res.body.meta.requestId).toBeTruthy();
    });

    it('derives every loyalty tier from loyaltyPoints at the documented boundaries', async () => {
      const cases = [
        { points: 0, tier: 'Hạng Đồng' },
        { points: 999, tier: 'Hạng Đồng' },
        { points: 1000, tier: 'Hạng Bạc' },
        { points: 1999, tier: 'Hạng Bạc' },
        { points: 2000, tier: 'Hạng Vàng' },
        { points: 4999, tier: 'Hạng Vàng' },
        { points: 5000, tier: 'Hạng Bạch Kim' },
        { points: 9999, tier: 'Hạng Bạch Kim' },
        { points: 10000, tier: 'Hạng Kim Cương' },
      ];
      const user = seedUser();

      for (const { points, tier } of cases) {
        user.loyaltyPoints = points;
        const res = await request(app)
          .get('/api/v1/member/profile')
          .set('Authorization', `Bearer ${bearerToken(user)}`);
        expect(res.status).toBe(200);
        expect(res.body.data.loyaltyTier).toBe(tier);
        expect(res.body.data.loyaltyPoints).toBe(points);
      }
    });

    it('rejects a validly signed token whose member no longer exists with 401', async () => {
      const res = await request(app)
        .get('/api/v1/member/profile')
        .set(
          'Authorization',
          `Bearer ${bearerToken({ id: 9999, email: 'missing@sanve.vn', role: UserRole.MEMBER })}`,
        );

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('updates fullName and clears phone when phone is null', async () => {
      const user = seedUser();

      const res = await request(app)
        .put('/api/v1/member/profile')
        .set('Authorization', `Bearer ${bearerToken(user)}`)
        .send({ fullName: '  Nguyễn Văn Bình  ', phone: null });

      expect(res.status).toBe(200);
      expect(res.body.data.fullName).toBe('Nguyễn Văn Bình');
      expect(res.body.data.phone).toBeNull();
      expect(users[0]?.fullName).toBe('Nguyễn Văn Bình');
      expect(users[0]?.phone).toBeNull();
    });

    it('preserves phone when it is omitted and trims a supplied phone', async () => {
      const user = seedUser();
      const first = await request(app)
        .put('/api/v1/member/profile')
        .set('Authorization', `Bearer ${bearerToken(user)}`)
        .send({ fullName: 'Nguyễn Văn An' });
      expect(first.status).toBe(200);
      expect(first.body.data.phone).toBe('0909888684');

      const second = await request(app)
        .put('/api/v1/member/profile')
        .set('Authorization', `Bearer ${bearerToken(user)}`)
        .send({ fullName: 'Nguyễn Văn An', phone: ' 0911222333 ' });
      expect(second.status).toBe(200);
      expect(second.body.data.phone).toBe('0911222333');
      expect(users[0]?.phone).toBe('0911222333');
    });

    it('normalizes a +84 phone number to the local 0-prefixed format on update', async () => {
      const user = seedUser();

      const res = await request(app)
        .put('/api/v1/member/profile')
        .set('Authorization', `Bearer ${bearerToken(user)}`)
        .send({ fullName: 'Nguyễn Văn An', phone: '+84911223344' });

      expect(res.status).toBe(200);
      expect(res.body.data.phone).toBe('0911223344');
      expect(users[0]?.phone).toBe('0911223344');
    });

    it('rejects invalid profile payloads with 400 VALIDATION_FAILED without changing the member', async () => {
      const user = seedUser();
      const res = await request(app)
        .put('/api/v1/member/profile')
        .set('Authorization', `Bearer ${bearerToken(user)}`)
        .send({ fullName: 'A' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'fullName' })]),
      );
      expect(users[0]?.fullName).toBe('Nguyễn Văn An');
    });

    it('maps a duplicate phone constraint violation to 400 VALIDATION_FAILED', async () => {
      const user = seedUser();
      vi.mocked(userRepository.updateWhere).mockRejectedValueOnce(
        new UniqueConstraintError({
          message: 'Duplicate phone',
          errors: [],
          fields: { phone: '0909888684' },
        }),
      );

      const res = await request(app)
        .put('/api/v1/member/profile')
        .set('Authorization', `Bearer ${bearerToken(user)}`)
        .send({ fullName: 'Nguyễn Văn An', phone: '0909888684' });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'phone' })]),
      );
      expect(users[0]?.fullName).toBe('Nguyễn Văn An');
    });
  });

  describe('GET/POST/DELETE /api/v1/member/saved-passengers', () => {
    it('creates a saved passenger and encrypts documentNumber at rest while returning plaintext on create and list', async () => {
      const user = seedUser();
      const token = bearerToken(user);

      const created = await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${token}`)
        .send(validPassengerBody());

      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        id: 1,
        title: 'MR',
        lastName: 'NGUYEN',
        firstName: 'VAN AN',
        fullNameIata: 'NGUYEN VAN AN',
        passengerType: 'ADT',
        gender: 'MALE',
        dob: '1995-08-15',
        nationality: 'VN',
        documentType: 'PASSPORT',
        documentNumber: 'C9812345',
        passportExpiry: VALID_PASSPORT,
        isPassportValid6Months: true,
        loyaltyCardNumber: 'VN90123456',
      });

      const rawStored = savedPassengers[0]?.getDataValue('documentNumber');
      expect(rawStored).not.toBe('C9812345');
      expect(rawStored).toMatch(/^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
      expect(savedPassengers[0]?.documentNumber).toBe('C9812345');

      const second = await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${token}`)
        .send(validPassengerBody());
      expect(second.status).toBe(201);
      expect(savedPassengers[1]?.getDataValue('documentNumber')).not.toBe(rawStored);
      expect(savedPassengers[1]?.getDataValue('documentNumber')).toMatch(
        /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/,
      );

      const listed = await request(app)
        .get('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${token}`);
      expect(listed.status).toBe(200);
      expect(listed.body.data).toHaveLength(2);
      expect(listed.body.data[0].documentNumber).toBe('C9812345');
      expect(listed.body.data[1].documentNumber).toBe('C9812345');
    });

    it('derives passengerType from dob and computes passport validity against today', async () => {
      const user = seedUser();
      const token = bearerToken(user);

      const child = await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${token}`)
        .send(
          validPassengerBody({
            title: 'MISS',
            firstName: 'BE NHO',
            gender: PassengerGender.FEMALE,
            dob: isoDateYearsAgo(5),
            documentNumber: null,
            passportExpiry: isoDateYearsAgo(1),
          }),
        );
      expect(child.status).toBe(201);
      expect(child.body.data.passengerType).toBe('CHD');
      expect(child.body.data.documentNumber).toBeNull();
      expect(child.body.data.isPassportValid6Months).toBe(false);

      const infant = await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${token}`)
        .send(
          validPassengerBody({
            title: 'MISS',
            firstName: 'EM BE',
            gender: PassengerGender.FEMALE,
            dob: isoDateYearsAgo(1),
            documentNumber: null,
            passportExpiry: null,
          }),
        );
      expect(infant.status).toBe(201);
      expect(infant.body.data.passengerType).toBe('INF');
      expect(infant.body.data.isPassportValid6Months).toBeNull();
    });

    it('rejects lowercase/diacritic names, future birth dates, invalid dates and malformed document types with 400', async () => {
      const user = seedUser();
      const token = bearerToken(user);
      const futureDob = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const invalidPayloads = [
        validPassengerBody({ lastName: 'nguyen' }),
        validPassengerBody({ firstName: 'VĂN AN' }),
        validPassengerBody({ dob: futureDob }),
        validPassengerBody({ dob: '1995-02-30' }),
        validPassengerBody({ passportExpiry: '2031-02-30' }),
        validPassengerBody({ documentType: 'ID_CARD' }),
        validPassengerBody({ nationality: 'VNM' }),
        validPassengerBody({ documentNumber: 'Ạ'.repeat(60) }),
      ];

      for (const payload of invalidPayloads) {
        const res = await request(app)
          .post('/api/v1/member/saved-passengers')
          .set('Authorization', `Bearer ${token}`)
          .send(payload);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
      expect(savedPassengers).toHaveLength(0);
    });

    it('rejects a valid token for a deleted member with 401 instead of creating a passenger', async () => {
      const deletedMemberToken = bearerToken({
        id: 99999,
        email: 'deleted.member@sanve.vn',
        role: UserRole.MEMBER,
      });

      const res = await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${deletedMemberToken}`)
        .send(validPassengerBody());

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
      expect(savedPassengers).toHaveLength(0);
    });

    it('lists only the authenticated member saved passengers and never decrypts another member data', async () => {
      const userA = seedUser({ email: 'a@sanve.vn', phone: '0909888684' });
      const userB = seedUser({ email: 'b@sanve.vn', phone: '0909888685' });
      const tokenA = bearerToken(userA);
      const tokenB = bearerToken(userB);
      await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${tokenA}`)
        .send(validPassengerBody({ documentNumber: 'A1234567' }));
      await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${tokenB}`)
        .send(validPassengerBody({ documentNumber: 'B7654321' }));

      const listA = await request(app)
        .get('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(listA.status).toBe(200);
      expect(listA.body.data).toHaveLength(1);
      expect(listA.body.data[0].documentNumber).toBe('A1234567');
    });

    it('deletes only an owned passenger and returns 404 for another member or a missing row', async () => {
      const userA = seedUser({ email: 'a@sanve.vn', phone: '0909888684' });
      const userB = seedUser({ email: 'b@sanve.vn', phone: '0909888685' });
      const tokenA = bearerToken(userA);
      const tokenB = bearerToken(userB);
      const created = await request(app)
        .post('/api/v1/member/saved-passengers')
        .set('Authorization', `Bearer ${tokenA}`)
        .send(validPassengerBody());
      const passengerId = created.body.data.id as number;

      const foreignDelete = await request(app)
        .delete(`/api/v1/member/saved-passengers/${passengerId}`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(foreignDelete.status).toBe(404);
      expect(foreignDelete.body.error.code).toBe('NOT_FOUND');
      expect(savedPassengers).toHaveLength(1);

      const ownDelete = await request(app)
        .delete(`/api/v1/member/saved-passengers/${passengerId}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(ownDelete.status).toBe(200);
      expect(ownDelete.body.data).toEqual({ deletedId: passengerId });
      expect(savedPassengers).toHaveLength(0);

      const repeatDelete = await request(app)
        .delete(`/api/v1/member/saved-passengers/${passengerId}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(repeatDelete.status).toBe(404);
      expect(repeatDelete.body.error.code).toBe('NOT_FOUND');
    });

    it('rejects malformed saved-passenger path ids with 400 VALIDATION_FAILED', async () => {
      const user = seedUser();
      for (const id of ['abc', '0', '-1', '1.5']) {
        const res = await request(app)
          .delete(`/api/v1/member/saved-passengers/${id}`)
          .set('Authorization', `Bearer ${bearerToken(user)}`);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
    });
  });

  describe('GET /api/v1/member/bookings', () => {
    function mockBookingPage(
      bookings: MockBookingRecord[],
      counts: { UPCOMING: number; COMPLETED: number; CANCELLED: number } = {
        UPCOMING: bookings.length,
        COMPLETED: 0,
        CANCELLED: 0,
      },
    ): void {
      vi.mocked(bookingRepository.countMemberBookingTabs).mockResolvedValueOnce(counts);
      vi.mocked(bookingRepository.findAll).mockResolvedValueOnce(bookings as unknown as Booking[]);
    }

    it('returns the default UPCOMING tab with tabCounts, localized labels, local departure fields and pagination', async () => {
      const user = seedUser();
      mockBookingPage([makeBooking()], { UPCOMING: 2, COMPLETED: 4, CANCELLED: 1 });

      const res = await request(app)
        .get('/api/v1/member/bookings')
        .set('Authorization', `Bearer ${bearerToken(user)}`);

      expect(res.status).toBe(200);
      expect(res.body.data.tabCounts).toEqual({ UPCOMING: 2, COMPLETED: 4, CANCELLED: 1 });
      expect(res.body.data.pagination).toEqual({
        page: 0,
        size: 10,
        totalElements: 2,
        totalPages: 1,
      });
      expect(res.body.data.items).toEqual([
        {
          bookingId: 90012,
          pnrCode: 'VX8K9P',
          status: 'TICKETED',
          statusLabel: 'Đã xuất vé',
          routeSummary: 'SGN → HAN',
          flightNumber: 'VN 214',
          airlineCode: 'VN',
          departureLocal: '07:00',
          departureDateLabel: '10/12/2026',
          departureTimeUtc: '2026-12-10T00:00:00.000Z',
          timezoneLabel: 'GMT+7',
          passengerCount: 2,
          grandTotal: 2265000,
          currency: 'VND',
          ttlExpiresAt: null,
          availableActions: ['MANAGE_BOOKING', 'DOWNLOAD_ETICKET'],
        },
      ]);
    });

    it('uses the requested tab, page, size and Accept-Language to shape labels and pagination', async () => {
      const user = seedUser();
      mockBookingPage([makeBooking({ id: 90013, bookingCode: 'ZX1ABC' })], {
        UPCOMING: 2,
        COMPLETED: 4,
        CANCELLED: 1,
      });

      const res = await request(app)
        .get('/api/v1/member/bookings?tab=COMPLETED&page=1&size=2')
        .set('Authorization', `Bearer ${bearerToken(user)}`)
        .set('Accept-Language', 'en');

      expect(res.status).toBe(200);
      expect(res.body.data.pagination).toEqual({
        page: 1,
        size: 2,
        totalElements: 4,
        totalPages: 2,
      });
      expect(res.body.data.items[0].statusLabel).toBe('Ticketed');
      expect(vi.mocked(bookingRepository.findAll)).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: user.id }),
          limit: 2,
          offset: 2,
        }),
      );
    });

    it('exposes CONTINUE_PAYMENT only for a PENDING_PAYMENT booking whose TTL is still active', async () => {
      const user = seedUser();
      const futureTtl = new Date(Date.now() + 10 * 60 * 1000);
      mockBookingPage(
        [
          makeBooking({
            id: 90014,
            bookingCode: 'PAY123',
            status: BookingStatus.PENDING_PAYMENT,
            ttlExpiresAt: futureTtl,
          }),
        ],
        { UPCOMING: 1, COMPLETED: 0, CANCELLED: 0 },
      );

      const res = await request(app)
        .get('/api/v1/member/bookings?tab=UPCOMING')
        .set('Authorization', `Bearer ${bearerToken(user)}`);

      expect(res.status).toBe(200);
      expect(res.body.data.items[0].availableActions).toEqual([
        'MANAGE_BOOKING',
        'CONTINUE_PAYMENT',
      ]);
      expect(res.body.data.items[0].ttlExpiresAt).toBe(futureTtl.toISOString());
    });

    it('summarizes a multi-segment route and withholds CONTINUE_PAYMENT after TTL expiry', async () => {
      const user = seedUser();
      const expiredTtl = new Date(Date.now() - 60 * 1000);
      const firstBooking = makeBooking({
        id: 90015,
        bookingCode: 'MULTI1',
        status: BookingStatus.PENDING_PAYMENT,
        ttlExpiresAt: expiredTtl,
      });
      const firstSegment = firstBooking.segments[0];
      if (!firstSegment) {
        throw new Error('Test fixture must contain a first segment');
      }
      firstBooking.segments = [
        firstSegment,
        {
          ...firstSegment,
          id: 2,
          segmentOrder: 2,
          flight: {
            ...firstSegment.flight,
            id: 302,
            flightNumber: 'VN215',
            departureTime: new Date('2026-12-11T00:00:00.000Z'),
            arrivalTime: new Date('2026-12-11T02:00:00.000Z'),
            departureAirport: { codeIata: 'HAN', timezone: 'Asia/Ho_Chi_Minh' },
            arrivalAirport: { codeIata: 'DAD', timezone: 'Asia/Ho_Chi_Minh' },
          },
        },
      ];
      mockBookingPage([firstBooking], { UPCOMING: 1, COMPLETED: 0, CANCELLED: 0 });

      const res = await request(app)
        .get('/api/v1/member/bookings')
        .set('Authorization', `Bearer ${bearerToken(user)}`);

      expect(res.status).toBe(200);
      expect(res.body.data.items[0].routeSummary).toBe('SGN → HAN → DAD');
      expect(res.body.data.items[0].availableActions).toEqual(['MANAGE_BOOKING']);
      expect(res.body.data.items[0].ttlExpiresAt).toBe(expiredTtl.toISOString());
    });

    it('never returns another member booking even if the data layer yields a foreign row', async () => {
      const user = seedUser();
      mockBookingPage([makeBooking({ userId: user.id + 500 })], {
        UPCOMING: 1,
        COMPLETED: 0,
        CANCELLED: 0,
      });

      const res = await request(app)
        .get('/api/v1/member/bookings')
        .set('Authorization', `Bearer ${bearerToken(user)}`);

      expect(res.status).toBe(200);
      expect(res.body.data.items).toEqual([]);
    });

    it('validates tab, page and size query parameters', async () => {
      const user = seedUser();
      for (const query of ['tab=ARCHIVED', 'page=-1', 'page=abc', 'size=0', 'size=101']) {
        const res = await request(app)
          .get(`/api/v1/member/bookings?${query}`)
          .set('Authorization', `Bearer ${bearerToken(user)}`);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
    });
  });
});
