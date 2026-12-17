import { literal, Op, UniqueConstraintError, where, type Includeable, type WhereOptions } from 'sequelize';
import { i18next } from '../../config/i18n.js';
import {
  Airline,
  Airport,
  type Booking,
  BookingPassenger,
  BookingSegment,
  BookingStatus,
  bookingRepository,
  DocumentType,
  Flight,
  MEMBER_CANCELLED_BOOKING_STATUSES,
  MEMBER_COMPLETED_BOOKING_STATUSES,
  PassengerType,
  type PassengerGender,
  type SavedPassenger,
  savedPassengerRepository,
  toSafeId,
  toVndNumber,
  type User,
  type UserRole,
  type UserStatus,
  userRepository,
} from '../../database/index.js';
import { AppError } from '../common/apiResponse.js';
import type {
  BookingTab,
  MemberBookingsQuery,
  SavePassengerInput,
  UpdateMemberProfileInput,
} from './member.schema.js';

export type PassengerTitle = 'MR' | 'MS' | 'MRS' | 'MSTR' | 'MISS';
export type MemberBookingAction = 'MANAGE_BOOKING' | 'CONTINUE_PAYMENT' | 'DOWNLOAD_ETICKET';
export type MemberLanguage = 'vi' | 'en';

export interface MemberProfileData {
  id: number;
  email: string;
  phone: string | null;
  fullName: string;
  role: UserRole;
  status: UserStatus;
  loyaltyTier: string;
  loyaltyPoints: number;
  activePriceAlertsCount: number;
  availableVouchersCount: number;
  createdAt: string;
}

export interface SavedPassengerItem {
  id: number;
  title: PassengerTitle;
  lastName: string;
  firstName: string;
  fullNameIata: string;
  passengerType: PassengerType;
  gender: PassengerGender;
  dob: string;
  nationality: string;
  documentType: DocumentType;
  documentNumber: string | null;
  passportExpiry: string | null;
  isPassportValid6Months: boolean | null;
  loyaltyCardNumber: string | null;
}

export interface MemberBookingItem {
  bookingId: number;
  pnrCode: string;
  status: BookingStatus;
  statusLabel: string;
  routeSummary: string;
  flightNumber: string;
  airlineCode?: string;
  departureLocal: string;
  departureDateLabel: string;
  departureTimeUtc: string;
  timezoneLabel: string;
  passengerCount: number;
  grandTotal: number;
  currency: string;
  ttlExpiresAt: string | null;
  availableActions: MemberBookingAction[];
}

export interface MemberBookingsData {
  tabCounts: Record<BookingTab, number>;
  items: MemberBookingItem[];
  pagination: {
    page: number;
    size: number;
    totalElements: number;
    totalPages: number;
  };
}

const NON_MANAGEABLE_BOOKING_STATUSES: BookingStatus[] = [
  BookingStatus.DRAFT,
  BookingStatus.CANCELLED,
  BookingStatus.EXPIRED,
  BookingStatus.REFUNDED,
];

const memberBookingIncludes: Includeable[] = [
  {
    model: BookingSegment,
    as: 'segments',
    separate: true,
    order: [['segmentOrder', 'ASC']],
    include: [
      {
        model: Flight,
        as: 'flight',
        include: [
          { model: Airline, as: 'airline', attributes: ['id', 'codeIata'] },
          { model: Airport, as: 'departureAirport', attributes: ['id', 'codeIata', 'timezone'] },
          { model: Airport, as: 'arrivalAirport', attributes: ['id', 'codeIata', 'timezone'] },
        ],
      },
    ],
  },
  {
    model: BookingPassenger,
    as: 'passengers',
    separate: true,
    attributes: ['id'],
  },
];

export function resolveLoyaltyTier(loyaltyPoints: number): string {
  // Tier boundaries: Đồng < 1k ≤ Bạc < 2k ≤ Vàng < 5k ≤ Bạch Kim < 10k ≤ Kim Cương.
  const points = Number.isFinite(loyaltyPoints) ? Math.max(0, Math.trunc(loyaltyPoints)) : 0;
  if (points >= 10000) {
    return 'Hạng Kim Cương';
  }
  if (points >= 5000) {
    return 'Hạng Bạch Kim';
  }
  if (points >= 2000) {
    return 'Hạng Vàng';
  }
  if (points >= 1000) {
    return 'Hạng Bạc';
  }
  return 'Hạng Đồng';
}

function toDateOnly(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (value.length >= 10 && value.includes('T')) {
    return new Date(value).toISOString().slice(0, 10);
  }
  return value.slice(0, 10);
}

export function derivePassengerType(dob: string, referenceDate = new Date()): PassengerType {
  // BR-01's "INF >= 14 days" floor is validated at booking time against each departure date;
  // a saved passenger has no travel date yet.
  const birthDate = toDateOnly(dob);
  if (!birthDate) {
    return PassengerType.ADT;
  }
  const referenceDateOnly = referenceDate.toISOString().slice(0, 10);
  const [birthYear, birthMonth, birthDay] = birthDate.split('-').map(Number);
  const [referenceYear, referenceMonth, referenceDay] = referenceDateOnly.split('-').map(Number);
  if (
    birthYear === undefined ||
    birthMonth === undefined ||
    birthDay === undefined ||
    referenceYear === undefined ||
    referenceMonth === undefined ||
    referenceDay === undefined
  ) {
    return PassengerType.ADT;
  }

  let age = referenceYear - birthYear;
  if (
    referenceMonth < birthMonth ||
    (referenceMonth === birthMonth && referenceDay < birthDay)
  ) {
    age -= 1;
  }

  if (age < 2) {
    return PassengerType.INF;
  }
  if (age < 12) {
    return PassengerType.CHD;
  }
  return PassengerType.ADT;
}

function addMonthsClamped(dateOnly: string, months: number): string {
  const [yearPart, monthPart, dayPart] = dateOnly.split('-').map(Number);
  if (yearPart === undefined || monthPart === undefined || dayPart === undefined) {
    return dateOnly;
  }
  const targetMonthIndex = monthPart - 1 + months;
  const targetYear = yearPart + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(dayPart, daysInTargetMonth);
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

export function isPassportValidForSixMonths(
  passportExpiry: string | null,
  referenceDate = new Date(),
): boolean | null {
  if (!passportExpiry) {
    return null;
  }
  const today = referenceDate.toISOString().slice(0, 10);
  return passportExpiry >= addMonthsClamped(today, 6);
}

function toFullNameIata(lastName: string, firstName: string): string {
  return `${lastName} ${firstName}`.trim().replace(/\s+/g, ' ');
}

export function toSavedPassengerItem(
  passenger: SavedPassenger,
  referenceDate = new Date(),
): SavedPassengerItem {
  const dob = toDateOnly(passenger.dob) ?? '';
  const passportExpiry = toDateOnly(passenger.passportExpiry);
  return {
    id: toSafeId(passenger.id),
    title: passenger.title as PassengerTitle,
    lastName: passenger.lastName,
    firstName: passenger.firstName,
    fullNameIata: toFullNameIata(passenger.lastName, passenger.firstName),
    passengerType: derivePassengerType(dob, referenceDate),
    gender: passenger.gender,
    dob,
    nationality: passenger.nationality,
    documentType: passenger.documentType ?? DocumentType.PASSPORT,
    documentNumber: passenger.documentNumber ?? null,
    passportExpiry,
    isPassportValid6Months: isPassportValidForSixMonths(passportExpiry, referenceDate),
    loyaltyCardNumber: passenger.loyaltyCardNumber ?? null,
  };
}

interface MemberEntitlementCounts {
  activePriceAlertsCount: number;
  availableVouchersCount: number;
}

function getMemberEntitlementCounts(_userId: number): MemberEntitlementCounts {
  // TODO(BE-19 follow-up): replace these placeholders with member-scoped price-alert and
  // voucher-entitlement queries once the schema includes those tables.
  return {
    activePriceAlertsCount: 0,
    availableVouchersCount: 0,
  };
}

function toMemberProfileData(
  user: User,
  entitlements: MemberEntitlementCounts,
): MemberProfileData {
  const loyaltyPoints = Number(user.loyaltyPoints ?? 0);
  return {
    id: toSafeId(user.id),
    email: user.email,
    phone: user.phone ?? null,
    fullName: user.fullName,
    role: user.role,
    status: user.status,
    loyaltyTier: resolveLoyaltyTier(loyaltyPoints),
    loyaltyPoints,
    activePriceAlertsCount: entitlements.activePriceAlertsCount,
    availableVouchersCount: entitlements.availableVouchersCount,
    createdAt: new Date(user.createdAt).toISOString(),
  };
}

function lastDepartureExpression() {
  return literal(
    '(SELECT MAX(f.departure_time) FROM booking_segments bs INNER JOIN flights f ON f.id = bs.flight_id WHERE bs.booking_id = Booking.id)',
  );
}

export function buildMemberBookingWhere(
  userId: number,
  tab: BookingTab,
  now: Date,
): WhereOptions {
  // CANCELLED also groups expired/refunded/late-payment holds since the contract exposes 3 tabs.
  if (tab === 'CANCELLED') {
    return { userId, status: { [Op.in]: MEMBER_CANCELLED_BOOKING_STATUSES } };
  }
  if (tab === 'COMPLETED') {
    // Only issued tickets whose final segment has departed count as completed.
    return {
      userId,
      status: { [Op.in]: MEMBER_COMPLETED_BOOKING_STATUSES },
      [Op.and]: [where(lastDepartureExpression(), { [Op.lte]: now })],
    };
  }
  return {
    userId,
    status: { [Op.notIn]: MEMBER_CANCELLED_BOOKING_STATUSES },
    [Op.and]: [
      {
        [Op.or]: [
          { status: { [Op.notIn]: MEMBER_COMPLETED_BOOKING_STATUSES } },
          where(lastDepartureExpression(), { [Op.gt]: now }),
          where(lastDepartureExpression(), { [Op.is]: null }),
        ],
      },
    ],
  };
}

function normalizeTimeZone(timeZone: string | undefined): string {
  if (!timeZone) {
    return 'UTC';
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return timeZone;
  } catch {
    return 'UTC';
  }
}

function formatDeparture(
  date: Date,
  timeZoneInput: string | undefined,
): { departureLocal: string; departureDateLabel: string; timezoneLabel: string } {
  const timeZone = normalizeTimeZone(timeZoneInput);
  const dateParts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    dateParts.find((candidate) => candidate.type === type)?.value ?? '';
  const rawOffset =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(date)
      .find((candidate) => candidate.type === 'timeZoneName')?.value ?? 'GMT';
  const timezoneLabel = rawOffset === 'GMT' ? 'GMT+0' : rawOffset;
  return {
    departureLocal: `${part('hour')}:${part('minute')}`,
    departureDateLabel: `${part('day')}/${part('month')}/${part('year')}`,
    timezoneLabel,
  };
}

function formatFlightNumber(flightNumber: string, airlineCode: string | undefined): string {
  const trimmed = flightNumber.trim();
  if (!airlineCode) {
    return trimmed;
  }
  const normalizedCode = airlineCode.toUpperCase();
  if (trimmed.toUpperCase().startsWith(normalizedCode)) {
    const remainder = trimmed.slice(airlineCode.length).trim();
    return remainder ? `${normalizedCode} ${remainder}` : trimmed;
  }
  return trimmed ? `${normalizedCode} ${trimmed}` : trimmed;
}

function resolveAvailableActions(
  status: BookingStatus,
  ttlExpiresAt: Date | null,
  now: Date,
): MemberBookingAction[] {
  const actions: MemberBookingAction[] = [];
  if (!NON_MANAGEABLE_BOOKING_STATUSES.includes(status)) {
    actions.push('MANAGE_BOOKING');
  }
  if (
    status === BookingStatus.PENDING_PAYMENT &&
    ttlExpiresAt !== null &&
    ttlExpiresAt.getTime() > now.getTime()
  ) {
    actions.push('CONTINUE_PAYMENT');
  }
  if (status === BookingStatus.TICKETED || status === BookingStatus.EXCHANGED) {
    actions.push('DOWNLOAD_ETICKET');
  }
  return actions;
}

export function toMemberBookingItem(
  booking: Booking,
  now = new Date(),
  language: MemberLanguage = 'vi',
): MemberBookingItem {
  const segments = [...(booking.segments ?? [])].sort(
    (first, second) => first.segmentOrder - second.segmentOrder,
  );
  const firstSegment = segments[0];
  const firstFlight = firstSegment?.flight;
  const departureAirport = firstFlight?.departureAirport;
  const arrivalAirport = firstFlight?.arrivalAirport;
  const airlineCode = firstFlight?.airline?.codeIata;
  const parsedDeparture = firstFlight ? new Date(firstFlight.departureTime) : null;
  const departureDate =
    parsedDeparture && !Number.isNaN(parsedDeparture.getTime())
      ? parsedDeparture
      : new Date(booking.createdAt);
  const departureFields = formatDeparture(departureDate, departureAirport?.timezone);
  const routeCodes: string[] = [];
  for (const segment of segments) {
    const segmentDeparture = segment.flight?.departureAirport?.codeIata;
    const segmentArrival = segment.flight?.arrivalAirport?.codeIata;
    if (routeCodes.length === 0 && segmentDeparture) {
      routeCodes.push(segmentDeparture);
    }
    if (segmentArrival) {
      routeCodes.push(segmentArrival);
    }
  }
  if (routeCodes.length === 0) {
    if (departureAirport?.codeIata) {
      routeCodes.push(departureAirport.codeIata);
    }
    if (arrivalAirport?.codeIata) {
      routeCodes.push(arrivalAirport.codeIata);
    }
  }

  const parsedTtl = booking.ttlExpiresAt ? new Date(booking.ttlExpiresAt) : null;
  const ttlExpiresAt =
    parsedTtl && !Number.isNaN(parsedTtl.getTime()) && booking.status === BookingStatus.PENDING_PAYMENT
      ? parsedTtl
      : null;
  const statusLabel = i18next.t(`member.bookingStatus.${booking.status}`, {
    lng: language,
    defaultValue: booking.status,
  });

  return {
    bookingId: toSafeId(booking.id),
    pnrCode: booking.bookingCode,
    status: booking.status,
    statusLabel,
    routeSummary: routeCodes.join(' → '),
    flightNumber: firstFlight
      ? formatFlightNumber(firstFlight.flightNumber, airlineCode)
      : '',
    ...(airlineCode ? { airlineCode } : {}),
    ...departureFields,
    departureTimeUtc: departureDate.toISOString(),
    passengerCount: booking.passengers?.length ?? 0,
    grandTotal: toVndNumber(booking.grandTotal),
    currency: booking.currency,
    ttlExpiresAt: ttlExpiresAt ? ttlExpiresAt.toISOString() : null,
    availableActions: resolveAvailableActions(booking.status, ttlExpiresAt, now),
  };
}

function memberNotFound(): AppError {
  return new AppError({ statusCode: 401, code: 'UNAUTHORIZED' });
}

export class MemberService {
  async getProfile(userId: number): Promise<MemberProfileData> {
    const user = await userRepository.findById(userId);
    if (!user) {
      throw memberNotFound();
    }
    return toMemberProfileData(user, getMemberEntitlementCounts(userId));
  }

  async updateProfile(
    userId: number,
    input: UpdateMemberProfileInput,
  ): Promise<MemberProfileData> {
    const existing = await userRepository.findById(userId);
    if (!existing) {
      throw memberNotFound();
    }

    const values: { fullName: string; phone?: string | null } = {
      fullName: input.fullName,
    };
    if (input.phone !== undefined) {
      values.phone = input.phone;
    }

    try {
      await userRepository.updateWhere(values, { id: userId });
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          details: [{ field: 'phone', reason: 'Phone number is already in use.' }],
        });
      }
      throw error;
    }

    const updated = await userRepository.findById(userId);
    if (!updated) {
      throw memberNotFound();
    }
    return toMemberProfileData(updated, getMemberEntitlementCounts(userId));
  }

  async listSavedPassengers(userId: number): Promise<SavedPassengerItem[]> {
    const passengers = await savedPassengerRepository.findByUserId(userId);
    const now = new Date();
    return passengers.map((passenger) => toSavedPassengerItem(passenger, now));
  }

  async createSavedPassenger(
    userId: number,
    input: SavePassengerInput,
  ): Promise<SavedPassengerItem> {
    const user = await userRepository.findById(userId);
    if (!user) {
      throw memberNotFound();
    }
    const created = await savedPassengerRepository.create({
      userId,
      title: input.title,
      lastName: input.lastName,
      firstName: input.firstName,
      gender: input.gender,
      dob: input.dob,
      nationality: input.nationality,
      documentType: input.documentType,
      documentNumber: input.documentNumber ?? null,
      passportExpiry: input.passportExpiry ?? null,
      loyaltyCardNumber: input.loyaltyCardNumber ?? null,
    });
    return toSavedPassengerItem(created);
  }

  async deleteSavedPassenger(
    userId: number,
    savedPassengerId: number,
  ): Promise<{ deletedId: number }> {
    const deleted = await savedPassengerRepository.deleteWhere({
      id: savedPassengerId,
      userId,
    });
    if (deleted === 0) {
      throw new AppError({ statusCode: 404, code: 'NOT_FOUND' });
    }
    return { deletedId: toSafeId(savedPassengerId) };
  }

  async listBookings(
    userId: number,
    query: MemberBookingsQuery,
    language: MemberLanguage = 'vi',
  ): Promise<MemberBookingsData> {
    const now = new Date();
    const tabCounts: Record<BookingTab, number> =
      await bookingRepository.countMemberBookingTabs(userId, now);

    const safeOffset = Math.min(query.page * query.size, Number.MAX_SAFE_INTEGER);
    const bookings = await bookingRepository.findAll({
      where: buildMemberBookingWhere(userId, query.tab, now),
      include: memberBookingIncludes,
      order: [
        ['createdAt', 'DESC'],
        ['id', 'DESC'],
      ],
      limit: query.size,
      offset: safeOffset,
    });
    const ownBookings = bookings.filter((booking) => Number(booking.userId) === Number(userId));
    const totalElements = tabCounts[query.tab];
    return {
      tabCounts,
      items: ownBookings.map((booking) => toMemberBookingItem(booking, now, language)),
      pagination: {
        page: query.page,
        size: query.size,
        totalElements,
        totalPages: totalElements === 0 ? 0 : Math.ceil(totalElements / query.size),
      },
    };
  }
}

export const memberService = new MemberService();
