import { Decimal } from 'decimal.js';
import { Op, Transaction, type WhereOptions } from 'sequelize';
import { z } from 'zod';
import { toSafeId } from '../../database/dto.js';
import {
  Aircraft,
  Airline,
  Airport,
  AuditLog,
  Booking,
  BookingPassenger,
  BookingSegment,
  BookingStatus,
  CabinClass,
  Flight,
  FlightFareClass,
  FlightStatus,
  SeatInventory,
  SeatStatus,
  SeatType,
} from '../../database/models/index.js';
import { sequelize } from '../../database/sequelize.js';
import { AppError, type PageMeta } from '../common/apiResponse.js';
import type {
  CreateFlightScheduleInput,
  ListAdminFlightsQuery,
  ListAircraftsQuery,
  ListAirlinesQuery,
  UpdateFlightStatusInput,
} from './admin-flights.schema.js';

const seatMapConfigSchema = z.object({
  aircraftType: z.string().optional(),
  cabins: z
    .array(
      z.object({
        cabinClass: z.string().min(1),
        rows: z.tuple([z.number().int().positive(), z.number().int().positive()]),
        columns: z.array(z.string().min(1)).min(1),
        aislesAfter: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  exitRows: z.array(z.number().int().positive()).optional(),
  extraLegroomRows: z.array(z.number().int().positive()).optional(),
  frontRows: z.array(z.number().int().positive()).optional(),
});

export interface AdminAirlineDto {
  id: number;
  codeIata: string;
  name: string;
  logoUrl: string | null;
  isActive: boolean;
}

export interface AdminAircraftDto {
  id: number;
  airlineId: number;
  airlineCode: string;
  airlineName: string;
  modelName: string;
  seatCapacity: number;
  seatMapConfig: Record<string, unknown> | null;
}

export interface AdminFareClassAllocationDto {
  fareClassId: number;
  classCode: string;
  fareFamilyName: string;
  cabinClass: CabinClass;
  bookedSeats: number;
  allocatedSeats: number;
  availableSeats: number;
}

export interface AdminFlightDto {
  id: number;
  flightNumber: string;
  airlineCode: string;
  airlineName: string;
  origin: string;
  destination: string;
  departureTimeLocal: string;
  arrivalTimeLocal: string;
  departureTimeUtc: string;
  arrivalTimeUtc: string;
  schedulePattern: string;
  aircraftModel: string;
  seatCapacity: number;
  status: FlightStatus;
  delayMinutes: number;
  fareClasses: AdminFareClassAllocationDto[];
}

export interface AdminFlightsPageDto {
  iropsSuggestion: {
    flightId: number;
    flightNumber: string;
    status: FlightStatus;
    delayMinutes: number;
    affectedPassengersCount: number;
  } | null;
  items: AdminFlightDto[];
  pagination: PageMeta;
}

export interface UpdateFlightStatusResultDto {
  flightId: number;
  flightNumber: string;
  status: FlightStatus;
  delayMinutes: number;
  affectedTicketedPassengersCount: number;
  suggestIropsNotification: boolean;
}

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getLocalParts(date: Date, timeZone: string): LocalDateParts {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');

  const rawHour = pick('hour');
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: pick('minute'),
    second: pick('second'),
  };
}

function toDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getLocalDateKey(date: Date, timeZone: string): string {
  const p = getLocalParts(date, timeZone);
  return toDateKey(p.year, p.month, p.day);
}

function getIsoWeekdayFromYmd(year: number, month: number, day: number): number {
  const jsDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

function addOneCalendarDay(year: number, month: number, day: number): {
  year: number;
  month: number;
  day: number;
} {
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  };
}

/**
 * Chuyển đổi giờ địa phương (year, month, day, hour, minute, second) tại timezone sân bay sang Date UTC.
 * An toàn với cả timezone không DST (Asia/Ho_Chi_Minh) và vùng có DST (America/New_York, Europe/London...).
 */
function localDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = targetUtcMs;

  // Lặp 2 bước hội tụ offset chính xác qua mốc chuyển DST
  for (let i = 0; i < 2; i += 1) {
    const p = getLocalParts(new Date(guess), timeZone);
    const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const offsetMs = asUtcMs - guess;
    guess = targetUtcMs - offsetMs;
  }

  return new Date(guess);
}

function formatLocalHHmm(date: Date, timeZone: string): string {
  try {
    const p = getLocalParts(date, timeZone);
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  } catch {
    const h = String(date.getUTCHours()).padStart(2, '0');
    const m = String(date.getUTCMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }
}

function formatSchedulePattern(recurrenceDays?: number[]): string {
  if (!recurrenceDays || recurrenceDays.length === 0) {
    return 'Chuyến lẻ';
  }
  const sorted = Array.from(new Set(recurrenceDays)).sort((a, b) => a - b);
  if (sorted.length === 7) {
    return 'T2–CN';
  }
  const labels: Record<number, string> = {
    1: 'T2',
    2: 'T3',
    3: 'T4',
    4: 'T5',
    5: 'T6',
    6: 'T7',
    7: 'CN',
  };
  return sorted.map((d) => labels[d] ?? String(d)).join(', ');
}

function toDecimalString(amount: number): string {
  return new Decimal(amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

function generateSeatRecordsFromConfig(
  flightId: number,
  seatCapacity: number,
  rawConfig: Record<string, unknown> | null | undefined,
): Array<{
  flightId: number;
  seatNumber: string;
  cabinClass: string;
  seatType: SeatType;
  extraFee: string;
  status: SeatStatus;
  version: number;
}> {
  const parsed = seatMapConfigSchema.safeParse(rawConfig ?? {});
  if (!parsed.success) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'Cấu hình sơ đồ ghế (seatMapConfig) của tàu bay không hợp lệ.',
      details: parsed.error.issues.map((issue) => ({
        field: `seatMapConfig.${issue.path.join('.')}`,
        reason: issue.message,
      })),
    });
  }

  const config = parsed.data;
  const exitRows = new Set(config.exitRows ?? []);
  const extraLegroomRows = new Set(config.extraLegroomRows ?? []);
  const frontRows = new Set(config.frontRows ?? []);
  const seenSeatNumbers = new Set<string>();
  const seats: Array<{
    flightId: number;
    seatNumber: string;
    cabinClass: string;
    seatType: SeatType;
    extraFee: string;
    status: SeatStatus;
    version: number;
  }> = [];

  if (Array.isArray(config.cabins) && config.cabins.length > 0) {
    for (const cabin of config.cabins) {
      const [startRow, endRow] = cabin.rows;
      if (endRow < startRow) {
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          message: `Cấu hình hàng ghế không hợp lệ cho khoang ${cabin.cabinClass} (${startRow}..${endRow}).`,
        });
      }

      for (let row = startRow; row <= endRow; row += 1) {
        for (const col of cabin.columns) {
          const seatNumber = `${row}${col.trim().toUpperCase()}`;
          if (seenSeatNumbers.has(seatNumber)) {
            throw new AppError({
              statusCode: 400,
              code: 'VALIDATION_FAILED',
              message: `Cấu hình sơ đồ ghế bị trùng số ghế ${seatNumber}.`,
            });
          }
          seenSeatNumbers.add(seatNumber);

          let seatType = SeatType.STANDARD;
          let extraFee = '0.00';

          if (cabin.cabinClass === CabinClass.BUSINESS || cabin.cabinClass === CabinClass.FIRST) {
            seatType = SeatType.FRONT;
          } else if (exitRows.has(row)) {
            seatType = SeatType.EXIT_ROW;
            extraFee = '250000.00';
          } else if (extraLegroomRows.has(row)) {
            seatType = SeatType.EXTRA_LEGROOM;
            extraFee = '250000.00';
          } else if (frontRows.has(row)) {
            seatType = SeatType.FRONT;
            extraFee = '180000.00';
          }

          seats.push({
            flightId,
            seatNumber,
            cabinClass: cabin.cabinClass,
            seatType,
            extraFee,
            status: SeatStatus.AVAILABLE,
            version: 0,
          });
        }
      }
    }

    if (seats.length > seatCapacity) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: `Số ghế sinh từ seatMapConfig (${seats.length}) vượt quá sức chứa tàu bay (${seatCapacity}).`,
      });
    }

    return seats;
  }

  // Fallback layout (6 ghế/hàng A-F) nếu tàu bay chưa cấu hình chi tiết cabins
  const cols = ['A', 'B', 'C', 'D', 'E', 'F'];
  const totalRows = Math.ceil(seatCapacity / cols.length);
  for (let row = 1; row <= totalRows; row += 1) {
    for (const col of cols) {
      if (seats.length >= seatCapacity) break;
      seats.push({
        flightId,
        seatNumber: `${row}${col}`,
        cabinClass: CabinClass.ECONOMY,
        seatType: row <= 3 ? SeatType.FRONT : SeatType.STANDARD,
        extraFee: row <= 3 ? '180000.00' : '0.00',
        status: SeatStatus.AVAILABLE,
        version: 0,
      });
    }
  }

  return seats;
}

function buildOccurrenceDates(
  baseDeparture: Date,
  baseArrival: Date,
  departureTimeZone: string,
  recurrenceDays?: number[],
  recurrenceEndDate?: string | null,
): Array<{ departureTime: Date; arrivalTime: Date; localDateKey: string }> {
  const durationMs = baseArrival.getTime() - baseDeparture.getTime();
  const safeTz = departureTimeZone || 'Asia/Ho_Chi_Minh';

  if (!recurrenceDays || recurrenceDays.length === 0 || !recurrenceEndDate) {
    return [
      {
        departureTime: baseDeparture,
        arrivalTime: baseArrival,
        localDateKey: getLocalDateKey(baseDeparture, safeTz),
      },
    ];
  }

  const startLocal = getLocalParts(baseDeparture, safeTz);
  const startDateKey = toDateKey(startLocal.year, startLocal.month, startLocal.day);

  if (recurrenceEndDate < startDateKey) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'Ngày kết thúc lặp lại (recurrenceEndDate) phải lớn hơn hoặc bằng ngày khởi hành địa phương.',
      details: [{ field: 'recurrenceEndDate', reason: 'recurrenceEndDate must be >= local departure date' }],
    });
  }

  const allowedIsoDays = new Set(recurrenceDays);
  const occurrences: Array<{ departureTime: Date; arrivalTime: Date; localDateKey: string }> = [];
  const MAX_OCCURRENCES = 180;

  let cur = { year: startLocal.year, month: startLocal.month, day: startLocal.day };
  while (true) {
    const key = toDateKey(cur.year, cur.month, cur.day);
    if (key > recurrenceEndDate) {
      break;
    }

    const isoDay = getIsoWeekdayFromYmd(cur.year, cur.month, cur.day);
    if (allowedIsoDays.has(isoDay)) {
      const depCandidate = localDateTimeToUtc(
        cur.year,
        cur.month,
        cur.day,
        startLocal.hour,
        startLocal.minute,
        startLocal.second,
        safeTz,
      );
      occurrences.push({
        departureTime: depCandidate,
        arrivalTime: new Date(depCandidate.getTime() + durationMs),
        localDateKey: key,
      });

      if (occurrences.length > MAX_OCCURRENCES) {
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          message: `Số lượng chuyến bay tạo hàng loạt vượt quá giới hạn tối đa ${MAX_OCCURRENCES} chuyến mỗi lần.`,
          details: [{ field: 'recurrenceEndDate', reason: `Exceeds max ${MAX_OCCURRENCES} flights per batch` }],
        });
      }
    }

    cur = addOneCalendarDay(cur.year, cur.month, cur.day);
  }

  if (occurrences.length === 0) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'Không có ngày nào khớp với recurrenceDays trong khoảng thời gian đã chọn.',
      details: [{ field: 'recurrenceDays', reason: 'No matching days before recurrenceEndDate' }],
    });
  }

  return occurrences;
}

function mapFlightToAdminDto(
  flight: Flight,
  schedulePattern = 'Chuyến lẻ',
): AdminFlightDto {
  const airline = flight.airline;
  const aircraft = flight.aircraft;
  const depAirport = flight.departureAirport;
  const arrAirport = flight.arrivalAirport;

  const fareClasses: AdminFareClassAllocationDto[] = (flight.fareClasses ?? []).map((fc) => {
    const allocated = Number(fc.seatsCapacity);
    const available = Number(fc.seatsAvailable);
    const booked = Math.max(0, allocated - available);
    return {
      fareClassId: toSafeId(fc.id),
      classCode: fc.classCode,
      fareFamilyName: fc.fareFamilyName,
      cabinClass: fc.cabinClass,
      bookedSeats: booked,
      allocatedSeats: allocated,
      availableSeats: available,
    };
  });

  return {
    id: toSafeId(flight.id),
    flightNumber: flight.flightNumber,
    airlineCode: airline?.codeIata ?? '',
    airlineName: airline?.name ?? '',
    origin: depAirport?.codeIata ?? '',
    destination: arrAirport?.codeIata ?? '',
    departureTimeLocal: formatLocalHHmm(flight.departureTime, depAirport?.timezone ?? 'Asia/Ho_Chi_Minh'),
    arrivalTimeLocal: formatLocalHHmm(flight.arrivalTime, arrAirport?.timezone ?? 'Asia/Ho_Chi_Minh'),
    departureTimeUtc: flight.departureTime.toISOString(),
    arrivalTimeUtc: flight.arrivalTime.toISOString(),
    schedulePattern,
    aircraftModel: aircraft?.modelName ?? '',
    seatCapacity: Number(aircraft?.seatCapacity ?? 0),
    status: flight.status,
    delayMinutes: Number(flight.delayMinutes ?? 0),
    fareClasses,
  };
}

async function countAffectedTicketedPassengers(flightId: number): Promise<number> {
  const segments = await BookingSegment.findAll({
    where: { flightId },
    attributes: ['bookingId'],
    include: [
      {
        model: Booking,
        as: 'booking',
        required: true,
        where: {
          status: {
            [Op.in]: [BookingStatus.TICKETED, BookingStatus.SCHEDULE_CHANGED],
          },
        },
        attributes: ['id'],
      },
    ],
  });

  if (segments.length === 0) {
    return 0;
  }

  const bookingIds = Array.from(new Set(segments.map((s) => toSafeId(s.bookingId))));
  return BookingPassenger.count({
    where: {
      bookingId: { [Op.in]: bookingIds },
    },
  });
}

async function bulkInsertChunked<T>(
  items: T[],
  chunkSize: number,
  inserter: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    await inserter(items.slice(i, i + chunkSize));
  }
}

export class AdminFlightsService {
  async listAirlines(query: ListAirlinesQuery): Promise<AdminAirlineDto[]> {
    const where: WhereOptions<Airline> = {};

    if (typeof query.isActive === 'boolean') {
      where.isActive = query.isActive;
    }

    if (query.keyword && query.keyword.length > 0) {
      const kw = `%${query.keyword}%`;
      Object.assign(where, {
        [Op.or]: [
          { codeIata: { [Op.like]: kw } },
          { name: { [Op.like]: kw } },
        ],
      });
    }

    const airlines = await Airline.findAll({
      where,
      order: [['codeIata', 'ASC']],
    });

    return airlines.map((a) => ({
      id: toSafeId(a.id),
      codeIata: a.codeIata,
      name: a.name,
      logoUrl: a.logoUrl ?? null,
      isActive: Boolean(a.isActive),
    }));
  }

  async listAircrafts(query: ListAircraftsQuery): Promise<AdminAircraftDto[]> {
    const where: WhereOptions<Aircraft> = {};
    if (query.airlineId !== undefined) {
      where.airlineId = query.airlineId;
    }

    const aircrafts = await Aircraft.findAll({
      where,
      include: [{ model: Airline, as: 'airline', required: true }],
      order: [
        ['airlineId', 'ASC'],
        ['modelName', 'ASC'],
      ],
    });

    return aircrafts.map((ac) => ({
      id: toSafeId(ac.id),
      airlineId: toSafeId(ac.airlineId),
      airlineCode: ac.airline?.codeIata ?? '',
      airlineName: ac.airline?.name ?? '',
      modelName: ac.modelName,
      seatCapacity: Number(ac.seatCapacity),
      seatMapConfig: (ac.seatMapConfig as Record<string, unknown>) ?? null,
    }));
  }

  async listFlights(query: ListAdminFlightsQuery): Promise<AdminFlights
