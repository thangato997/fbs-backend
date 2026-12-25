import { Decimal } from 'decimal.js';
import { Op, Transaction, UniqueConstraintError, type WhereOptions } from 'sequelize';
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
        cabinClass: z.nativeEnum(CabinClass),
        rows: z
          .tuple([z.number().int().positive(), z.number().int().positive()])
          .refine(([start, end]) => end >= start, 'Cabin end row must be >= start row'),
        columns: z.array(z.string().trim().min(1).max(2)).min(1),
        aislesAfter: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  exitRows: z.array(z.number().int().positive()).optional(),
  extraLegroomRows: z.array(z.number().int().positive()).optional(),
  frontRows: z.array(z.number().int().positive()).optional(),
});

const MIN_FLIGHT_DURATION_MS = 30 * 60 * 1000;
const IROPS_SUGGESTION_WINDOW_MS = 24 * 60 * 60 * 1000;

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

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string;
  isoWeekday: number;
}

function getLocalParts(date: Date, timeZone: string): LocalDateTimeParts {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '0';

  const year = Number(read('year'));
  const month = Number(read('month'));
  const day = Number(read('day'));
  const rawHour = Number(read('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(read('minute'));
  const second = Number(read('second'));

  const weekdayMap: Record<string, number> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  const isoWeekday = weekdayMap[read('weekday')] ?? 1;
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  return { year, month, day, hour, minute, second, dateStr, isoWeekday };
}

function addLocalCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number; dateStr: string } {
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  return {
    year: y,
    month: m,
    day: d,
    dateStr: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
  };
}

function getOffsetMsAt(instantMs: number, timeZone: string): number {
  const local = getLocalParts(new Date(instantMs), timeZone);
  const localAsUtcMs = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  );
  return localAsUtcMs - Math.floor(instantMs / 1000) * 1000;
}

/**
 * Resolve a local wall-clock time in `timeZone` to a UTC instant.
 *
 * DST policy (explicit):
 * - Ambiguous wall time (fall back, occurs twice): choose the earlier UTC instant.
 * - Nonexistent wall time (spring forward gap): normalize to the first valid local
 *   time after the gap (equivalent to "compatible" DST disambiguation).
 */
export function zonedLocalToUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);

  // Thu thập các offset khả dĩ quanh thời điểm đích (bao gồm trước/sau chuyển DST).
  const candidateOffsets = new Set<number>();
  for (const hourDelta of [-48, -24, -12, -6, -3, 0, 3, 6, 12, 24, 48]) {
    candidateOffsets.add(getOffsetMsAt(targetAsUtcMs + hourDelta * 3_600_000, timeZone));
  }

  const exactCandidates: number[] = [];
  let firstAfterGap: { localAsUtcMs: number; candidateMs: number } | null = null;

  for (const offsetMs of candidateOffsets) {
    const candidateMs = targetAsUtcMs - offsetMs;
    const actual = getLocalParts(new Date(candidateMs), timeZone);
    const localAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );

    if (localAsUtcMs === targetAsUtcMs) {
      exactCandidates.push(candidateMs);
    } else if (localAsUtcMs > targetAsUtcMs) {
      // Giờ địa phương không tồn tại do DST gap: chọn mốc hợp lệ sớm nhất sau gap.
      if (!firstAfterGap || localAsUtcMs < firstAfterGap.localAsUtcMs) {
        firstAfterGap = { localAsUtcMs, candidateMs };
      }
    }
  }

  if (exactCandidates.length > 0) {
    // Giờ trùng do fall back: chọn instant UTC sớm hơn (lần xuất hiện đầu tiên).
    return new Date(Math.min(...exactCandidates));
  }

  if (firstAfterGap) {
    return new Date(firstAfterGap.candidateMs);
  }

  // Fallback fixed-point cho dữ liệu timezone bất thường.
  let candidateMs = targetAsUtcMs;
  for (let i = 0; i < 4; i += 1) {
    const actual = getLocalParts(new Date(candidateMs), timeZone);
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const diffMs = targetAsUtcMs - actualAsUtcMs;
    if (diffMs === 0) break;
    candidateMs += diffMs;
  }

  return new Date(candidateMs);
}

function formatLocalHHmm(date: Date, timeZone: string): string {
  try {
    const { hour, minute } = getLocalParts(date, timeZone);
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  } catch {
    return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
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

type SeatTemplate = {
  seatNumber: string;
  cabinClass: CabinClass;
  seatType: SeatType;
  extraFee: string;
  status: SeatStatus;
  version: number;
};

function buildSeatTemplateFromConfig(
  seatCapacity: number,
  rawConfig: Record<string, unknown> | null | undefined,
): SeatTemplate[] {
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
  const seats: SeatTemplate[] = [];

  if (Array.isArray(config.cabins) && config.cabins.length > 0) {
    for (const cabin of config.cabins) {
      const [startRow, endRow] = cabin.rows;
      for (let row = startRow; row <= endRow; row += 1) {
        for (const col of cabin.columns) {
          const seatNumber = `${row}${col.toUpperCase()}`;
          if (seenSeatNumbers.has(seatNumber)) {
            throw new AppError({
              statusCode: 400,
              code: 'VALIDATION_FAILED',
              message: `Cấu hình sơ đồ ghế bị trùng số ghế ${seatNumber}.`,
              details: [{ field: 'seatMapConfig.cabins', reason: `Duplicate seatNumber ${seatNumber}` }],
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
  }

  if (seats.length > seatCapacity) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: `Số ghế sinh từ seatMapConfig (${seats.length}) vượt quá seatCapacity của tàu bay (${seatCapacity}).`,
      details: [
        {
          field: 'seatMapConfig',
          reason: `Generated seats (${seats.length}) exceed seatCapacity (${seatCapacity})`,
        },
      ],
    });
  }

  if (seats.length > 0) {
    return seats;
  }

  const cols = ['A', 'B', 'C', 'D', 'E', 'F'];
  const totalRows = Math.ceil(seatCapacity / cols.length);
  for (let row = 1; row <= totalRows; row += 1) {
    for (const col of cols) {
      if (seats.length >= seatCapacity) break;
      seats.push({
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

export function buildOccurrenceDates(
  baseDeparture: Date,
  baseArrival: Date,
  timeZone: string,
  recurrenceDays?: number[],
  recurrenceEndDate?: string | null,
): Array<{ departureTime: Date; arrivalTime: Date; localDate: string }> {
  const durationMs = baseArrival.getTime() - baseDeparture.getTime();
  const baseLocal = getLocalParts(baseDeparture, timeZone);

  if (!recurrenceDays || recurrenceDays.length === 0 || !recurrenceEndDate) {
    return [
      {
        departureTime: baseDeparture,
        arrivalTime: baseArrival,
        localDate: baseLocal.dateStr,
      },
    ];
  }

  if (recurrenceEndDate < baseLocal.dateStr) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'Ngày kết thúc lặp lại (recurrenceEndDate) phải lớn hơn hoặc bằng ngày khởi hành địa phương.',
      details: [
        {
          field: 'recurrenceEndDate',
          reason: `recurrenceEndDate (${recurrenceEndDate}) must be >= local departure date (${baseLocal.dateStr})`,
        },
      ],
    });
  }

  const allowedIsoDays = new Set(recurrenceDays);
  const occurrences: Array<{ departureTime: Date; arrivalTime: Date; localDate: string }> = [];
  const MAX_OCCURRENCES = 180;

  let dayOffset = 0;
  while (true) {
    const cal = addLocalCalendarDays(baseLocal.year, baseLocal.month, baseLocal.day, dayOffset);
    if (cal.dateStr > recurrenceEndDate) {
      break;
    }

    const candidateDep = zonedLocalToUtcDate(
      cal.year,
      cal.month,
      cal.day,
      baseLocal.hour,
      baseLocal.minute,
      baseLocal.second,
      timeZone,
    );
    const candidateLocal = getLocalParts(candidateDep, timeZone);

    if (allowedIsoDays.has(candidateLocal.isoWeekday)) {
      occurrences.push({
        departureTime: candidateDep,
        arrivalTime: new Date(candidateDep.getTime() + durationMs),
        localDate: candidateLocal.dateStr,
      });

      if (occurrences.length > MAX_OCCURRENCES) {
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          message: `Số lượng chuyến bay tạo hàng loạt vượt quá giới hạn tối đa ${MAX_OCCURRENCES} chuyến mỗi lần.`,
          details: [
            { field: 'recurrenceEndDate', reason: `Exceeds max ${MAX_OCCURRENCES} flights per batch` },
          ],
        });
      }
    }

    dayOffset += 1;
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

async function bulkInsertInChunks<T extends Record<string, unknown>>(
  records: T[],
  chunkSize: number,
  insertFn: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < records.length; i += chunkSize) {
    const chunk = records.slice(i, i + chunkSize);
    await insertFn(chunk);
  }
}

function mapFlightToAdminDto(flight: Flight): AdminFlightDto {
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
    departureTimeLocal: formatLocalHHmm(
      flight.departureTime,
      depAirport?.timezone ?? 'Asia/Ho_Chi_Minh',
    ),
    arrivalTimeLocal: formatLocalHHmm(
      flight.arrivalTime,
      arrAirport?.timezone ?? 'Asia/Ho_Chi_Minh',
    ),
    departureTimeUtc: flight.departureTime.toISOString(),
    arrivalTimeUtc: flight.arrivalTime.toISOString(),
    schedulePattern: flight.schedulePattern ?? 'Chuyến lẻ',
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
          status: BookingStatus.TICKETED,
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

export class AdminFlightsService {
  async listAirlines(query: ListAirlinesQuery): Promise<AdminAirlineDto[]> {
    const where: WhereOptions<Airline> = {};

    if (typeof query.isActive === 'boolean') {
      where.isActive = query.isActive;
    }

    if (query.keyword && query.keyword.length > 0) {
      const kw = `%${query.keyword}%`;
      Object.assign(where, {
        [Op.or]: [{ codeIata: { [Op.like]: kw } }, { name: { [Op.like]: kw } }],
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

  async listFlights(query: ListAdminFlightsQuery): Promise<AdminFlightsPageDto> {
    const where: WhereOptions<Flight> = {};
    if (query.status) {
      where.status = query.status;
    }

    const offset = query.page * query.size;

    const { count, rows } = await Flight.findAndCountAll({
      where,
      distinct: true,
      include: [
        { model: Airline, as: 'airline', required: true },
        { model: Aircraft, as: 'aircraft', required: true },
        { model: Airport, as: 'departureAirport', required: true },
        { model: Airport, as: 'arrivalAirport', required: true },
        { model: FlightFareClass, as: 'fareClasses', required: false },
      ],
      order: [
        ['departureTime', 'ASC'],
        ['id', 'ASC'],
      ],
      limit: query.size,
      offset,
    });

    const items = rows.map((flight) => mapFlightToAdminDto(flight));

    let iropsSuggestion: AdminFlightsPageDto['iropsSuggestion'] = null;
    const iropsCutoff = new Date(Date.now() - IROPS_SUGGESTION_WINDOW_MS);
    const iropsCandidates = await Flight.findAll({
      where: {
        updatedAt: { [Op.gte]: iropsCutoff },
        [Op.or]: [
          { status: FlightStatus.CANCELLED },
          { status: FlightStatus.DELAYED, delayMinutes: { [Op.gte]: 240 } },
        ],
      },
      order: [['updatedAt', 'DESC']],
      limit: 10,
    });

    for (const candidate of iropsCandidates) {
      const candidateFlightId = toSafeId(candidate.id);
      const affectedPassengersCount = await countAffectedTicketedPassengers(candidateFlightId);
      if (affectedPassengersCount > 0) {
        iropsSuggestion = {
          flightId: candidateFlightId,
          flightNumber: candidate.flightNumber,
          status: candidate.status,
          delayMinutes: Number(candidate.delayMinutes ?? 0),
          affectedPassengersCount,
        };
        break;
      }
    }

    return {
      iropsSuggestion,
      items,
      pagination: {
        page: query.page,
        size: query.size,
        totalElements: count,
        totalPages: count === 0 ? 0 : Math.ceil(count / query.size),
      },
    };
  }

  async createFlightSchedule(
    input: CreateFlightScheduleInput,
    actor: { userId: number; ipAddress?: string | null },
  ): Promise<AdminFlightDto[]> {
    const [airline, aircraft, depAirport, arrAirport] = await Promise.all([
      Airline.findByPk(input.airlineId),
      Aircraft.findByPk(input.aircraftId),
      Airport.findByPk(input.departureAirportId),
      Airport.findByPk(input.arrivalAirportId),
    ]);

    if (!airline) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'Hãng hàng không không tồn tại.',
        details: [{ field: 'airlineId', reason: 'Airline not found' }],
      });
    }

    if (!aircraft) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'Tàu bay không tồn tại.',
        details: [{ field: 'aircraftId', reason: 'Aircraft not found' }],
      });
    }

    if (toSafeId(aircraft.airlineId) !== toSafeId(airline.id)) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'Tàu bay đã chọn không thuộc hãng hàng không tương ứng.',
        details: [{ field: 'aircraftId', reason: 'Aircraft does not belong to airlineId' }],
      });
    }

    if (!depAirport || !arrAirport) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'Sân bay đi hoặc sân bay đến không tồn tại.',
        details: [
          {
            field: !depAirport ? 'departureAirportId' : 'arrivalAirportId',
            reason: 'Airport not found',
          },
        ],
      });
    }

    const totalAllocatedSeats = input.fareClassAllocations.reduce(
      (sum, item) => sum + item.seatsCapacity,
      0,
    );
    const aircraftCapacity = Number(aircraft.seatCapacity);

    if (totalAllocatedSeats > aircraftCapacity) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: `Tổng số ghế phân bổ (${totalAllocatedSeats}) vượt quá sức chứa tối đa của tàu bay ${aircraft.modelName} (${aircraftCapacity} ghế).`,
        details: [
          {
            field: 'fareClassAllocations',
            reason: `Total seatsCapacity (${totalAllocatedSeats}) exceeds aircraft.seatCapacity (${aircraftCapacity})`,
          },
        ],
      });
    }

    const depTimeZone = depAirport.timezone || 'Asia/Ho_Chi_Minh';
    const baseDeparture = new Date(input.departureTime);
    const baseArrival = new Date(input.arrivalTime);
    const occurrences = buildOccurrenceDates(
      baseDeparture,
      baseArrival,
      depTimeZone,
      input.recurrenceDays,
      input.recurrenceEndDate,
    );

    const seatTemplates = buildSeatTemplateFromConfig(aircraftCapacity, aircraft.seatMapConfig);

    const schedulePattern = formatSchedulePattern(input.recurrenceDays);
    const normalizedFlightNumber = input.flightNumber.trim().toUpperCase();

    const createInTransaction: () => Promise<number[]> = () =>
      sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (t) => {
        const requestedLocalDates = new Set(occurrences.map((o) => o.localDate));

        const existingFlights = await Flight.findAll({
          where: {
            flightNumber: normalizedFlightNumber,
            serviceDate: { [Op.in]: Array.from(requestedLocalDates) },
          },
          attributes: ['id', 'serviceDate'],
          transaction: t,
        });

        const duplicateDates = existingFlights
          .map((ef) => ef.serviceDate)
          .filter((d) => requestedLocalDates.has(d));

        if (duplicateDates.length > 0) {
          const uniqueDupDates = Array.from(new Set(duplicateDates)).sort();
          throw new AppError({
            statusCode: 400,
            code: 'VALIDATION_FAILED',
            message: `Số hiệu chuyến bay ${normalizedFlightNumber} đã tồn tại vào các ngày: ${uniqueDupDates.join(', ')}.`,
            details: uniqueDupDates.map((d) => ({
              field: 'flightNumber',
              reason: `Duplicate flightNumber ${normalizedFlightNumber} on local date ${d}`,
            })),
          });
        }

        const ids: number[] = [];
        const allFareClassRecords: Array<Record<string, unknown>> = [];
        const allSeatRecords: Array<Record<string, unknown>> = [];

        for (const occ of occurrences) {
          const flight = await Flight.create(
            {
              flightNumber: normalizedFlightNumber,
              airlineId: toSafeId(airline.id),
              aircraftId: toSafeId(aircraft.id),
              departureAirportId: toSafeId(depAirport.id),
              arrivalAirportId: toSafeId(arrAirport.id),
              departureTerminal: input.departureTerminal ?? null,
              arrivalTerminal: input.arrivalTerminal ?? null,
              departureTime: occ.departureTime,
              arrivalTime: occ.arrivalTime,
              serviceDate: occ.localDate,
              schedulePattern,
              status: FlightStatus.ON_TIME,
              delayMinutes: 0,
            },
            { transaction: t },
          );

          const flightId = toSafeId(flight.id);
          ids.push(flightId);

          for (let idx = 0; idx < input.fareClassAllocations.length; idx += 1) {
            const fc = input.fareClassAllocations[idx]!;
            allFareClassRecords.push({
              flightId,
              cabinClass: fc.cabinClass,
              classCode: fc.classCode.trim().toUpperCase(),
              fareFamilyName: fc.fareFamilyName.trim(),
              isPopular: idx === 0,
              baseFare: toDecimalString(fc.baseFare),
              taxAmount: toDecimalString(fc.taxAmount),
              surcharge: toDecimalString(fc.surcharge),
              carryOnKg:
                fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST
                  ? 14
                  : 7,
              checkedBaggageKg:
                fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST
                  ? 40
                  : 20,
              seatSelectionFree:
                fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST,
              refundable:
                fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST,
              exchangeable: true,
              refundFee: '300000.00',
              exchangeFee: '360000.00',
              seatsCapacity: fc.seatsCapacity,
              seatsAvailable: fc.seatsCapacity,
              version: 0,
            });
          }

          allSeatRecords.push(
            ...seatTemplates.map((seat) => ({
              ...seat,
              flightId,
            })),
          );
        }

        await bulkInsertInChunks(allFareClassRecords, 500, (chunk) =>
          FlightFareClass.bulkCreate(chunk as never, { transaction: t }),
        );
        await bulkInsertInChunks(allSeatRecords, 2000, (chunk) =>
          SeatInventory.bulkCreate(chunk as never, { transaction: t }),
        );

        await AuditLog.create(
          {
            userId: actor.userId,
            action: 'CREATE_FLIGHT_SCHEDULE',
            entityName: 'flights',
            entityId: ids[0] ?? 0,
            oldValues: null,
            newValues: {
              flightNumber: normalizedFlightNumber,
              createdCount: ids.length,
              flightIds: ids,
              totalAllocatedSeats,
              aircraftCapacity,
            },
            ipAddress: actor.ipAddress ?? null,
          },
          { transaction: t },
        );

        return ids;
      },
    );

    let createdFlightIds: number[];
    try {
      createdFlightIds = await createInTransaction();
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new AppError({
          statusCode: 400,
          code: 'VALIDATION_FAILED',
          message: `Số hiệu chuyến bay ${normalizedFlightNumber} đã tồn tại trong ngày khởi hành.`,
          details: [{ field: 'flightNumber', reason: 'Duplicate flightNumber for serviceDate' }],
        });
      }
      throw error;
    }

    const createdFlights = await Flight.findAll({
      where: { id: { [Op.in]: createdFlightIds } },
      include: [
        { model: Airline, as: 'airline', required: true },
        { model: Aircraft, as: 'aircraft', required: true },
        { model: Airport, as: 'departureAirport', required: true },
        { model: Airport, as: 'arrivalAirport', required: true },
        { model: FlightFareClass, as: 'fareClasses', required: false },
      ],
      order: [
        ['departureTime', 'ASC'],
        ['id', 'ASC'],
      ],
    });

    return createdFlights.map((f) => mapFlightToAdminDto(f));
  }

  async updateFlightStatus(
    flightId: number,
    input: UpdateFlightStatusInput,
    actor: { userId: number; ipAddress?: string | null },
  ): Promise<UpdateFlightStatusResultDto> {
    if (input.status === FlightStatus.DELAYED && (!input.delayMinutes || input.delayMinutes <= 0)) {
      throw new AppError({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: 'Vui lòng nhập số phút trễ chuyến (delayMinutes > 0) khi chuyển trạng thái DELAYED.',
        details: [
          { field: 'delayMinutes', reason: 'delayMinutes must be > 0 when status is DELAYED' },
        ],
      });
    }

    const updated = await sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (t) => {
        const flight = await Flight.findByPk(flightId, {
          lock: t.LOCK.UPDATE,
          transaction: t,
        });

        if (!flight) {
          throw new AppError({
            statusCode: 404,
            code: 'NOT_FOUND',
            message: `Không tìm thấy chuyến bay với ID ${flightId}.`,
          });
        }

        const oldDelayMinutes =
          flight.status === FlightStatus.DELAYED ? Number(flight.delayMinutes ?? 0) : 0;
        const oldValues = {
          status: flight.status,
          delayMinutes: Number(flight.delayMinutes ?? 0),
          departureTime: flight.departureTime.toISOString(),
          arrivalTime: flight.arrivalTime.toISOString(),
        };

        const effectiveDelayMinutes =
          input.status === FlightStatus.DELAYED ? (input.delayMinutes ?? 0) : 0;
        const deltaMinutes = effectiveDelayMinutes - oldDelayMinutes;

        let nextDepartureTime = flight.departureTime;
        let nextArrivalTime = flight.arrivalTime;

        if (input.newDepartureTime) {
          nextDepartureTime = new Date(input.newDepartureTime);
        } else if (deltaMinutes !== 0) {
          nextDepartureTime = new Date(flight.departureTime.getTime() + deltaMinutes * 60_000);
        }

        if (input.newArrivalTime) {
          nextArrivalTime = new Date(input.newArrivalTime);
        } else if (deltaMinutes !== 0) {
          nextArrivalTime = new Date(flight.arrivalTime.getTime() + deltaMinutes * 60_000);
        }

        if (nextArrivalTime.getTime() - nextDepartureTime.getTime() <= MIN_FLIGHT_DURATION_MS) {
          throw new AppError({
            statusCode: 400,
            code: 'VALIDATION_FAILED',
            message: 'Thời gian hạ cánh sau khi cập nhật phải lớn hơn thời gian khởi hành hơn 30 phút.',
            details: [
              {
                field: 'newArrivalTime',
                reason: 'arrivalTime must be more than 30 minutes after departureTime',
              },
            ],
          });
        }

        flight.status = input.status;
        flight.delayMinutes = effectiveDelayMinutes;
        flight.departureTime = nextDepartureTime;
        flight.arrivalTime = nextArrivalTime;
        await flight.save({ transaction: t });

        await AuditLog.create(
          {
            userId: actor.userId,
            action: 'UPDATE_FLIGHT_STATUS',
            entityName: 'flights',
            entityId: toSafeId(flight.id),
            oldValues,
            newValues: {
              status: flight.status,
              delayMinutes: flight.delayMinutes,
              departureTime: flight.departureTime.toISOString(),
              arrivalTime: flight.arrivalTime.toISOString(),
              reason: input.reason ?? null,
            },
            ipAddress: actor.ipAddress ?? null,
          },
          { transaction: t },
        );

        return {
          flightId: toSafeId(flight.id),
          flightNumber: flight.flightNumber,
          status: flight.status,
          delayMinutes: Number(flight.delayMinutes),
        };
      },
    );

    const affectedTicketedPassengersCount = await countAffectedTicketedPassengers(updated.flightId);
    const suggestIropsNotification =
      updated.status === FlightStatus.CANCELLED ||
      (updated.status === FlightStatus.DELAYED && updated.delayMinutes >= 240);

    return {
      ...updated,
      affectedTicketedPassengersCount,
      suggestIropsNotification,
    };
  }
}

export const adminFlightsService = new AdminFlightsService();
