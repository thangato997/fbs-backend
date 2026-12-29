import { randomInt } from 'node:crypto';
import { Decimal } from 'decimal.js';
import { Transaction, UniqueConstraintError } from 'sequelize';
import { i18next } from '../../config/i18n.js';
import {
  type Booking,
  bookingPassengerRepository,
  bookingRepository,
  bookingSegmentRepository,
  BookingStatus,
  type BookingPassenger,
  type BookingSegment,
  auditLogRepository,
  DocumentType,
  flightFareClassRepository,
  flightRepository,
  type Flight,
  PassengerGender,
  PassengerType,
  savedPassengerRepository,
  seatInventoryRepository,
  SeatStatus,
  toSafeId,
} from '../../database/index.js';
import { sequelize } from '../../database/sequelize.js';
import { normalizeVietnamesePhone } from '../common/phone.js';
import { AppError } from '../common/apiResponse.js';
import type { Clock } from '../flight/flight-common.js';
import type { MvpFlightPricingConfig } from '../flight/flight-pricing.config.js';
import { flightRepriceService, type QuoteResult } from '../flight/flight-reprice.service.js';
import {
  repriceTokenService,
  type RepriceTokenPassengers,
  type RepriceTokenPayload,
  type RepriceTokenSegment,
} from '../flight/flight-reprice.token.js';
import type { SupportedLocale } from '../flight/flight-search.timezone.js';
import {
  type BookingCreatedDataDto,
  type BookingPassengerSummarySource,
  type BookingSegmentWithFlight,
  type LoadedFlight,
  toBookingCreatedData,
} from './booking.mapper.js';
import {
  type BookingPassengerInput,
  type BookingPassengerTitle,
  type CreateBookingInput,
} from './booking.schema.js';
import { seatHoldService } from './booking-seat-hold.service.js';
import {
  buildValidationError,
  validateBookingPassengers,
} from './booking.validation.js';

export const BOOKING_TTL_MS = 15 * 60 * 1000;
const BOOKING_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const BOOKING_CODE_LENGTH = 6;
const BOOKING_CODE_MAX_ATTEMPTS = 5;

const PASSENGER_TYPE_RANK: Record<PassengerType, number> = {
  [PassengerType.ADT]: 0,
  [PassengerType.CHD]: 1,
  [PassengerType.INF]: 2,
};

const GENDER_BY_TITLE: Record<BookingPassengerTitle, PassengerGender> = {
  MR: PassengerGender.MALE,
  MSTR: PassengerGender.MALE,
  MS: PassengerGender.FEMALE,
  MRS: PassengerGender.FEMALE,
  MISS: PassengerGender.FEMALE,
};

export interface CreateBookingContext {
  input: CreateBookingInput;
  idempotencyKey: string;
  sessionId: string | null;
  userId: number | null;
  ipAddress: string | null;
  locale: SupportedLocale;
}

interface PersistBookingParams {
  context: CreateBookingContext;
  passengers: BookingPassengerInput[];
  segments: RepriceTokenSegment[];
  quote: QuoteResult;
  seatsRequired: number;
  now: Date;
}

function toDecimalString(value: number): string {
  return new Decimal(value).toFixed(2);
}

function countPassengersByType(passengers: BookingPassengerInput[]): RepriceTokenPassengers {
  return {
    adult: passengers.filter((p) => p.type === PassengerType.ADT).length,
    child: passengers.filter((p) => p.type === PassengerType.CHD).length,
    infant: passengers.filter((p) => p.type === PassengerType.INF).length,
  };
}

function assertTokenMatchesRequest(
  input: CreateBookingInput,
  token: RepriceTokenPayload,
  locale: SupportedLocale,
): void {
  const segmentsMatch =
    input.segments.length === token.segments.length &&
    input.segments.every(
      (segment, index) =>
        segment.flightId === token.segments[index]?.flightId &&
        segment.fareClassId === token.segments[index]?.fareClassId,
    );
  if (!segmentsMatch) {
    throw buildValidationError(
      'segments',
      i18next.t('booking.errors.segmentsMismatchToken', { lng: locale }),
    );
  }

  const counts = countPassengersByType(input.passengers);
  const countsMatch =
    counts.adult === token.passengers.adult &&
    counts.child === token.passengers.child &&
    counts.infant === token.passengers.infant;
  if (!countsMatch) {
    throw buildValidationError(
      'passengers',
      i18next.t('booking.errors.passengerCountMismatchToken', { lng: locale }),
    );
  }
}

function assertLoadedFlight(
  flight: Flight | undefined,
  flightId: number,
): asserts flight is LoadedFlight {
  if (!flight?.airline || !flight.aircraft || !flight.departureAirport || !flight.arrivalAirport) {
    throw new Error(`Flight ${flightId} is missing associations required for booking response`);
  }
}

function isIdempotencyKeyViolation(error: unknown): boolean {
  if (!(error instanceof UniqueConstraintError)) {
    return false;
  }
  return (
    error.message.includes('idempotency_key') ||
    Object.keys(error.fields).some((field) => field.includes('idempotency_key'))
  );
}

interface BookingRecords {
  segments: BookingSegment[];
  passengers: BookingPassenger[];
}

interface RequestFingerprintSource {
  contact: { fullName: string; email: string; phone: string };
  segments: Array<{ flightId: number; fareClassId: number }>;
  passengers: Array<{
    type: string;
    title: string;
    lastName: string;
    firstName: string;
    dob: string;
    nationality: string;
    documentNumber: string | null;
    passportExpiry: string | null;
  }>;
}

// Business fields only: the reprice token and seat selections are not persisted, so they cannot be compared.
function buildRequestFingerprint(source: RequestFingerprintSource): string {
  const passengers = source.passengers.map((passenger) => JSON.stringify(passenger)).sort();
  return JSON.stringify({ contact: source.contact, segments: source.segments, passengers });
}

function buildOutOfSeatsError(): AppError {
  return new AppError({ statusCode: 409, code: 'OUT_OF_SEATS' });
}

class FareChangedDuringLockError extends Error {
  constructor() {
    super('Fare changed while acquiring row lock');
    this.name = 'FareChangedDuringLockError';
  }
}

const MAX_INFANT_CAPACITY_RATIO = 0.1;

export class BookingService {
  private readonly pricingConfig: MvpFlightPricingConfig;
  private readonly defaultClock: Clock;

  constructor(pricingConfig: MvpFlightPricingConfig, defaultClock: Clock = () => new Date()) {
    this.pricingConfig = pricingConfig;
    this.defaultClock = defaultClock;
  }

  async createBooking(context: CreateBookingContext): Promise<BookingCreatedDataDto> {
    const { input, idempotencyKey, locale } = context;
    const now = this.defaultClock();

    const existing = await bookingRepository.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      return this.replayBooking(existing, context, now);
    }

    const token = repriceTokenService.verify(input.repriceToken, locale);
    assertTokenMatchesRequest(input, token, locale);

    const quote = await flightRepriceService.quote(
      { selectedSegments: token.segments, passengers: token.passengers },
      { locale, pricingConfig: this.pricingConfig, clock: () => now, segmentFieldPrefix: 'segments' },
    );

    validateBookingPassengers({
      passengers: input.passengers,
      segments: quote.pricedSegments.map(({ resolved }) => ({
        departureTime: new Date(resolved.flight.departureTime),
        arrivalTime: new Date(resolved.flight.arrivalTime),
        departureTimeZone: resolved.departureAirport.timezone,
        arrivalTimeZone: resolved.arrivalAirport.timezone,
      })),
      isInternational: quote.isInternational,
      locale,
    });

    const grandTotal = quote.priceBreakdown.totalAllInAmount;
    if (grandTotal !== token.totalAmount) {
      throw this.buildPriceChangedError(token, grandTotal, quote.isInternational, now);
    }

    const sessionId = context.sessionId;
    const seatsRequired = token.passengers.adult + token.passengers.child;
    const heldKeys = await this.holdSeats(context, quote);

    let persisted: { booking: Booking; passengers: BookingPassengerSummarySource[] };
    try {
      persisted = await sequelize.transaction(
        { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
        (transaction) =>
          this.persistBooking(
            { context, passengers: input.passengers, segments: token.segments, quote, seatsRequired, now },
            transaction,
          ),
      );
    } catch (error) {
      // Never release seat holds on duplicate Idempotency-Key: the winning request may share sessionId.
      if (isIdempotencyKeyViolation(error)) {
        throw new AppError({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
      }
      if (sessionId && heldKeys.length > 0) {
        await seatHoldService.releaseKeys(heldKeys, sessionId);
      }
      if (error instanceof FareChangedDuringLockError) {
        const freshQuote = await flightRepriceService.quote(
          { selectedSegments: token.segments, passengers: token.passengers },
          {
            locale,
            pricingConfig: this.pricingConfig,
            clock: () => now,
            segmentFieldPrefix: 'segments',
          },
        );
        throw this.buildPriceChangedError(
          token,
          freshQuote.priceBreakdown.totalAllInAmount,
          freshQuote.isInternational,
          now,
        );
      }
      throw error;
    }

    const segmentsWithFlights: BookingSegmentWithFlight[] = quote.pricedSegments.map(
      ({ resolved }) => ({
        segment: { flightId: toSafeId(resolved.flight.id) },
        flight: {
          flightNumber: resolved.flight.flightNumber,
          departureTerminal: resolved.flight.departureTerminal ?? null,
          arrivalTerminal: resolved.flight.arrivalTerminal ?? null,
          departureTime: resolved.flight.departureTime,
          arrivalTime: resolved.flight.arrivalTime,
          airline: {
            codeIata: resolved.airline.codeIata,
            name: resolved.airline.name,
            logoUrl: resolved.airline.logoUrl ?? null,
          },
          aircraft: {
            modelName: resolved.aircraft.modelName,
          },
          departureAirport: {
            codeIata: resolved.departureAirport.codeIata,
            cityName: resolved.departureAirport.cityName,
            airportName: resolved.departureAirport.airportName,
            timezone: resolved.departureAirport.timezone,
          },
          arrivalAirport: {
            codeIata: resolved.arrivalAirport.codeIata,
            cityName: resolved.arrivalAirport.cityName,
            airportName: resolved.arrivalAirport.airportName,
            timezone: resolved.arrivalAirport.timezone,
          },
        },
      }),
    );

    return toBookingCreatedData({
      booking: persisted.booking,
      segments: segmentsWithFlights,
      passengers: persisted.passengers,
      locale,
      now,
    });
  }

  private buildPriceChangedError(
    token: RepriceTokenPayload,
    newTotalAmount: number,
    isInternational: boolean,
    now: Date,
  ): AppError {
    const { token: newToken, expiresAt } = repriceTokenService.sign({
      segments: token.segments,
      passengers: token.passengers,
      totalAmount: newTotalAmount,
      isInternational,
      now,
    });
    return new AppError({
      statusCode: 409,
      code: 'PRICE_CHANGED',
      repriceChange: {
        oldTotalAmount: token.totalAmount,
        newTotalAmount,
        priceDifference: new Decimal(newTotalAmount).minus(token.totalAmount).toNumber(),
        newRepriceToken: newToken,
        expiresAt: expiresAt.toISOString(),
      },
    });
  }

  private async holdSeats(
    context: CreateBookingContext,
    quote: QuoteResult,
  ): Promise<string[]> {
    const { input, sessionId, locale } = context;
    if (input.seatSelections.length === 0) {
      return [];
    }
    if (!sessionId) {
      throw buildValidationError(
        'sessionId',
        i18next.t('booking.errors.sessionIdRequired', { lng: locale }),
      );
    }

    const pricedByFlightId = new Map(
      quote.pricedSegments.map((priced) => [toSafeId(priced.resolved.flight.id), priced]),
    );
    const passengerByTempId = new Map(
      input.passengers.map((passenger) => [passenger.tempId, passenger]),
    );
    const seenFlightSeats = new Set<string>();
    const seenPassengerFlights = new Set<string>();

    for (let index = 0; index < input.seatSelections.length; index += 1) {
      const seat = input.seatSelections[index];
      if (!seat) {
        continue;
      }
      const pricedSegment = pricedByFlightId.get(seat.flightId);
      if (!pricedSegment) {
        throw buildValidationError(
          `seatSelections[${index}].flightId`,
          i18next.t('booking.errors.seatFlightNotInBooking', { lng: locale }),
        );
      }
      const passenger = passengerByTempId.get(seat.passengerTempId);
      if (!passenger) {
        throw buildValidationError(
          `seatSelections[${index}].passengerTempId`,
          i18next.t('booking.errors.seatPassengerNotFound', { lng: locale }),
        );
      }
      if (passenger.type === PassengerType.INF) {
        throw buildValidationError(
          `seatSelections[${index}].passengerTempId`,
          i18next.t('booking.errors.seatNotAllowedForInfant', { lng: locale }),
        );
      }
      const flightSeatKey = `${seat.flightId}:${seat.seatNumber}`;
      if (seenFlightSeats.has(flightSeatKey)) {
        throw buildValidationError(
          `seatSelections[${index}].seatNumber`,
          i18next.t('booking.errors.seatDuplicateInBooking', {
            lng: locale,
            seatNumber: seat.seatNumber,
          }),
        );
      }
      seenFlightSeats.add(flightSeatKey);

      const passengerFlightKey = `${seat.flightId}:${seat.passengerTempId}`;
      if (seenPassengerFlights.has(passengerFlightKey)) {
        throw buildValidationError(
          `seatSelections[${index}].seatNumber`,
          i18next.t('booking.errors.seatPassengerDuplicate', { lng: locale }),
        );
      }
      seenPassengerFlights.add(passengerFlightKey);

      const inventory = await seatInventoryRepository.findByFlightAndSeat(
        seat.flightId,
        seat.seatNumber,
      );
      if (!inventory) {
        throw buildValidationError(
          `seatSelections[${index}].seatNumber`,
          i18next.t('booking.errors.seatNotFound', {
            lng: locale,
            seatNumber: seat.seatNumber,
          }),
        );
      }
      if (inventory.status !== SeatStatus.AVAILABLE) {
        throw new AppError({ statusCode: 409, code: 'SEAT_ALREADY_LOCKED' });
      }
      if (inventory.cabinClass !== pricedSegment.resolved.fareClass.cabinClass) {
        throw buildValidationError(
          `seatSelections[${index}].seatNumber`,
          i18next.t('booking.errors.seatCabinClassMismatch', {
            lng: locale,
            seatNumber: seat.seatNumber,
          }),
        );
      }
    }

    const sortedTargets = input.seatSelections
      .map((seat) => ({ flightId: seat.flightId, seatNumber: seat.seatNumber }))
      .sort((a, b) => a.flightId - b.flightId || a.seatNumber.localeCompare(b.seatNumber));

    return seatHoldService.claimSeats(sortedTargets, sessionId);
  }

  private async persistBooking(
    params: PersistBookingParams,
    transaction: Transaction,
  ): Promise<{ booking: Booking; passengers: BookingPassengerSummarySource[] }> {
    const { context, passengers, segments, quote, seatsRequired, now } = params;
    const { input, idempotencyKey, userId, ipAddress, locale } = context;

    const pricedByFareClassId = new Map(
      quote.pricedSegments.map((priced) => [toSafeId(priced.resolved.fareClass.id), priced]),
    );
    const infantCount = passengers.filter((p) => p.type === PassengerType.INF).length;

    // Lock fare classes in ascending (flightId, fareClassId) order to avoid deadlocks (AGENTS.md §4).
    const lockOrder = [...segments].sort(
      (a, b) => a.flightId - b.flightId || a.fareClassId - b.fareClassId,
    );
    for (const segment of lockOrder) {
      const fareClass = await flightFareClassRepository.findById(segment.fareClassId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!fareClass || fareClass.seatsAvailable < seatsRequired) {
        throw buildOutOfSeatsError();
      }
      const priced = pricedByFareClassId.get(segment.fareClassId);
      if (
        !priced ||
        !new Decimal(fareClass.baseFare).eq(priced.resolved.fareClass.baseFare) ||
        !new Decimal(fareClass.taxAmount).eq(priced.resolved.fareClass.taxAmount) ||
        !new Decimal(fareClass.surcharge).eq(priced.resolved.fareClass.surcharge)
      ) {
        throw new FareChangedDuringLockError();
      }
      if (infantCount > 0) {
        const seatCapacity = Number(priced.resolved.aircraft.seatCapacity);
        if (Number.isFinite(seatCapacity) && seatCapacity > 0) {
          const maxInfants = Math.floor(seatCapacity * MAX_INFANT_CAPACITY_RATIO);
          const activeInfants = await bookingPassengerRepository.countActiveInfantsByFlight(
            segment.flightId,
            transaction,
          );
          if (activeInfants + infantCount > maxInfants) {
            throw buildValidationError(
              'passengers',
              i18next.t('booking.errors.infantCapacityExceeded', {
                lng: locale,
                flightNumber: priced.resolved.flight.flightNumber,
                max: maxInfants,
              }),
            );
          }
        }
      }
      const decremented = await flightFareClassRepository.decrementSeatsAvailable(
        segment.fareClassId,
        seatsRequired,
        fareClass.version,
        transaction,
      );
      if (!decremented) {
        throw buildOutOfSeatsError();
      }
    }

    const bookingCode = await this.generateBookingCode(transaction);
    const { priceBreakdown } = quote;
    const booking = await bookingRepository.create(
      {
        bookingCode,
        userId,
        promotionId: null,
        contactFullName: input.contact.fullName,
        contactEmail: input.contact.email,
        contactPhone: normalizeVietnamesePhone(input.contact.phone),
        status: BookingStatus.PENDING_PAYMENT,
        totalBaseFare: toDecimalString(priceBreakdown.totalBaseFare),
        totalTax: toDecimalString(priceBreakdown.totalTaxAndSurcharge),
        totalServiceFee: toDecimalString(priceBreakdown.totalServiceFee),
        grandTotal: toDecimalString(priceBreakdown.totalAllInAmount),
        currency: 'VND',
        idempotencyKey,
        ttlExpiresAt: new Date(now.getTime() + BOOKING_TTL_MS),
      },
      { transaction },
    );

    await bookingSegmentRepository.bulkCreate(
      segments.map((segment, index) => ({
        bookingId: booking.id,
        flightId: segment.flightId,
        fareClassId: segment.fareClassId,
        segmentOrder: index + 1,
      })),
      { transaction },
    );

    const passengerIdByTempId = new Map<string, number>();
    const createdPassengers: BookingPassengerSummarySource[] = [];
    const orderedPassengers = [...passengers].sort(
      (a, b) => PASSENGER_TYPE_RANK[a.type] - PASSENGER_TYPE_RANK[b.type],
    );
    for (const passenger of orderedPassengers) {
      const created = await bookingPassengerRepository.create(
        {
          bookingId: booking.id,
          passengerType: passenger.type,
          title: passenger.title,
          lastName: passenger.lastName,
          firstName: passenger.firstName,
          dob: passenger.dob,
          gender: GENDER_BY_TITLE[passenger.title],
          nationality: passenger.nationality,
          documentNumber: passenger.documentNumber ?? null,
          passportExpiry: passenger.passportExpiry ?? null,
          accompanyingAdtId:
            passenger.type === PassengerType.INF && passenger.accompanyingAdtTempId
              ? (passengerIdByTempId.get(passenger.accompanyingAdtTempId) ?? null)
              : null,
        },
        { transaction },
      );
      const passengerId = toSafeId(created.id);
      passengerIdByTempId.set(passenger.tempId, passengerId);
      createdPassengers.push({
        id: passengerId,
        passengerType: passenger.type,
        title: passenger.title,
        lastName: passenger.lastName,
        firstName: passenger.firstName,
      });
    }

    await auditLogRepository.append(
      {
        userId,
        action: 'BOOKING_CREATED',
        entityName: 'bookings',
        entityId: booking.id,
        newValues: {
          status: booking.status,
          pnrCode: bookingCode,
          grandTotal: priceBreakdown.totalAllInAmount,
        },
        ipAddress,
      },
      { transaction },
    );

    if (userId !== null) {
      for (const passenger of passengers) {
        if (passenger.saveToProfile) {
          await this.saveToProfile(userId, passenger, quote.isInternational, transaction);
        }
      }
    }

    return { booking, passengers: createdPassengers };
  }

  private async saveToProfile(
    userId: number,
    passenger: BookingPassengerInput,
    isInternational: boolean,
    transaction: Transaction,
  ): Promise<void> {
    const existing = await savedPassengerRepository.findOne(
      { userId, lastName: passenger.lastName, firstName: passenger.firstName, dob: passenger.dob },
      { transaction },
    );
    if (existing) {
      return;
    }
    const documentType =
      !isInternational && passenger.documentNumber && !passenger.passportExpiry
        ? DocumentType.CCCD
        : DocumentType.PASSPORT;
    await savedPassengerRepository.create(
      {
        userId,
        title: passenger.title,
        lastName: passenger.lastName,
        firstName: passenger.firstName,
        gender: GENDER_BY_TITLE[passenger.title],
        dob: passenger.dob,
        nationality: passenger.nationality,
        documentType,
        documentNumber: passenger.documentNumber ?? null,
        passportExpiry: passenger.passportExpiry ?? null,
      },
      { transaction },
    );
  }

  private async generateBookingCode(transaction: Transaction): Promise<string> {
    for (let attempt = 0; attempt < BOOKING_CODE_MAX_ATTEMPTS; attempt += 1) {
      const code = Array.from(
        { length: BOOKING_CODE_LENGTH },
        () => BOOKING_CODE_ALPHABET[randomInt(BOOKING_CODE_ALPHABET.length)],
      ).join('');
      const existing = await bookingRepository.findByBookingCode(code, { transaction });
      if (!existing) {
        return code;
      }
    }
    throw new Error('Unable to generate a unique booking code');
  }

  private async replayBooking(
    existing: Booking,
    context: CreateBookingContext,
    now: Date,
  ): Promise<BookingCreatedDataDto> {
    const records = await this.loadBookingRecords(toSafeId(existing.id));
    const storedFingerprint = buildRequestFingerprint({
      contact: {
        fullName: existing.contactFullName,
        email: existing.contactEmail,
        phone: existing.contactPhone,
      },
      segments: records.segments.map((segment) => ({
        flightId: toSafeId(segment.flightId),
        fareClassId: toSafeId(segment.fareClassId),
      })),
      passengers: records.passengers.map((passenger) => ({
        type: passenger.passengerType,
        title: passenger.title,
        lastName: passenger.lastName,
        firstName: passenger.firstName,
        dob: passenger.dob,
        nationality: passenger.nationality,
        documentNumber: passenger.documentNumber ?? null,
        passportExpiry: passenger.passportExpiry ?? null,
      })),
    });
    const requestFingerprint = buildRequestFingerprint({
      contact: {
        fullName: context.input.contact.fullName,
        email: context.input.contact.email,
        phone: normalizeVietnamesePhone(context.input.contact.phone),
      },
      segments: context.input.segments,
      passengers: context.input.passengers.map((passenger) => ({
        type: passenger.type,
        title: passenger.title,
        lastName: passenger.lastName,
        firstName: passenger.firstName,
        dob: passenger.dob,
        nationality: passenger.nationality,
        documentNumber: passenger.documentNumber ?? null,
        passportExpiry: passenger.passportExpiry ?? null,
      })),
    });

    const existingUserId =
      existing.userId === null || existing.userId === undefined
        ? null
        : toSafeId(existing.userId);
    const ownerMatches = existingUserId === context.userId;
    if (!ownerMatches || storedFingerprint !== requestFingerprint) {
      throw new AppError({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
    }
    return this.buildResponse(existing, context.locale, now, records);
  }

  private async loadBookingRecords(bookingId: number): Promise<BookingRecords> {
    return {
      segments: await bookingSegmentRepository.findByBookingId(bookingId),
      passengers: await bookingPassengerRepository.findByBookingId(bookingId),
    };
  }

  private async buildResponse(
    booking: Booking,
    locale: SupportedLocale,
    now: Date,
    records?: BookingRecords,
  ): Promise<BookingCreatedDataDto> {
    const { segments, passengers } = records ?? (await this.loadBookingRecords(toSafeId(booking.id)));
    const flights = await flightRepository.findForReprice(
      segments.map((segment) => toSafeId(segment.flightId)),
      segments.map((segment) => toSafeId(segment.fareClassId)),
    );
    const flightById = new Map(flights.map((flight) => [toSafeId(flight.id), flight]));

    const segmentsWithFlights: BookingSegmentWithFlight[] = segments.map((segment) => {
      const flight = flightById.get(toSafeId(segment.flightId));
      assertLoadedFlight(flight, toSafeId(segment.flightId));
      return { segment, flight };
    });

    return toBookingCreatedData({
      booking,
      segments: segmentsWithFlights,
      passengers,
      locale,
      now,
    });
  }
}
