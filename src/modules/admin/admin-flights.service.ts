import { Decimal } from 'decimal.js';
import { Op, Transaction, type WhereOptions } from 'sequelize';
import { toSafeId, toVndNumber } from '../../database/dto.js';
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

interface CabinLayoutConfig {
  cabinClass: string;
  rows: [number, number];
  columns: string[];
  aislesAfter?: string[];
}

interface ParsedSeatMapConfig {
  cabins?: CabinLayoutConfig[];
  exitRows?: number[];
  extraLegroomRows?: number[];
  frontRows?: number[];
}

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

function formatLocalHHmm(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
    return `${hour === '24' ? '00' : hour}:${minute}`;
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
  const config = (rawConfig ?? {}) as ParsedSeatMapConfig;
  const exitRows = new Set(config.exitRows ?? []);
  const extraLegroomRows = new Set(config.extraLegroomRows ?? []);
  const frontRows = new Set(config.frontRows ?? []);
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
      for (let row = startRow; row <= endRow; row += 1) {
        for (const col of cabin.columns) {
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
            seatNumber: `${row}${col}`,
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

  if (seats.length > 0) {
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
  recurrenceDays?: number[],
  recurrenceEndDate?: string | null,
): Array<{ departureTime: Date; arrivalTime: Date }> {
  const durationMs = baseArrival.getTime() - baseDeparture.getTime();

  if (!recurrenceDays || recurrenceDays.length === 0 || !recurrenceEndDate) {
    return [{ departureTime: baseDeparture, arrivalTime: baseArrival }];
  }

  const allowedIsoDays = new Set(recurrenceDays);
  const endParts = recurrenceEndDate.split('-').map(Number);
  const endYear = endParts[0] ?? baseDeparture.getUTCFullYear();
  const endMonth = (endParts[1] ?? baseDeparture.getUTCMonth() + 1) - 1;
  const endDay = endParts[2] ?? baseDeparture.getUTCDate();
  const endBoundaryMs = Date.UTC(endYear, endMonth, endDay, 23, 59, 59, 999);

  if (endBoundaryMs < baseDeparture.getTime()) {
    throw new AppError({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'Ngày kết thúc lặp lại (recurrenceEndDate) phải lớn hơn hoặc bằng ngày khởi hành.',
      details: [{ field: 'recurrenceEndDate', reason: 'recurrenceEndDate must be >= departureTime date' }],
    });
  }

  const occurrences: Array<{ departureTime: Date; arrivalTime: Date }> = [];
  const DAY_MS = 24 * 60 * 60 * 1000;
  const MAX_OCCURRENCES = 180;

  for (let cursorMs = baseDeparture.getTime(); cursorMs <= endBoundaryMs; cursorMs += DAY_MS) {
    const depCandidate = new Date(cursorMs);
    // JS getUTCDay(): 0 = Chủ nhật -> đổi sang ISO 1 = Thứ 2 .. 7 = Chủ nhật
    const jsDay = depCandidate.getUTCDay();
    const isoDay = jsDay === 0 ? 7 : jsDay;

    if (allowedIsoDays.has(isoDay)) {
      occurrences.push({
        departureTime: depCandidate,
        arrivalTime: new Date(cursorMs + durationMs),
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

    // Kiểm tra có chuyến bay IROPS gần nhất (CANCELLED hoặc DELAYED >= 240p) để hiển thị banner ADM-07 -> ADM-05
    let iropsSuggestion: AdminFlightsPageDto['iropsSuggestion'] = null;
    const iropsFlight = await Flight.findOne({
      where: {
        [Op.or]: [
          { status: FlightStatus.CANCELLED },
          { status: FlightStatus.DELAYED, delayMinutes: { [Op.gte]: 240 } },
        ],
      },
      order: [['updatedAt', 'DESC']],
    });

    if (iropsFlight) {
      const iropsFlightId = toSafeId(iropsFlight.id);
      const affectedPassengersCount = await countAffectedTicketedPassengers(iropsFlightId);
      if (affectedPassengersCount > 0) {
        iropsSuggestion = {
          flightId: iropsFlightId,
          flightNumber: iropsFlight.flightNumber,
          status: iropsFlight.status,
          delayMinutes: Number(iropsFlight.delayMinutes ?? 0),
          affectedPassengersCount,
        };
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

    // Ràng buộc cốt lõi BE-24: Tổng seatsCapacity của tất cả các hạng vé <= aircraft.seatCapacity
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

    const baseDeparture = new Date(input.departureTime);
    const baseArrival = new Date(input.arrivalTime);
    const occurrences = buildOccurrenceDates(
      baseDeparture,
      baseArrival,
      input.recurrenceDays,
      input.recurrenceEndDate,
    );
    const schedulePattern = formatSchedulePattern(input.recurrenceDays);
    const normalizedFlightNumber = input.flightNumber.trim().toUpperCase();

    const createdFlightIds = await sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED },
      async (t) => {
        const ids: number[] = [];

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
              status: FlightStatus.ON_TIME,
              delayMinutes: 0,
            },
            { transaction: t },
          );

          const flightId = toSafeId(flight.id);
          ids.push(flightId);

          const fareClassRecords = input.fareClassAllocations.map((fc, idx) => ({
            flightId,
            cabinClass: fc.cabinClass,
            classCode: fc.classCode.trim().toUpperCase(),
            fareFamilyName: fc.fareFamilyName.trim(),
            isPopular: idx === 0,
            baseFare: toDecimalString(fc.baseFare),
            taxAmount: toDecimalString(fc.taxAmount),
            surcharge: toDecimalString(fc.surcharge),
            carryOnKg: fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST ? 14 : 7,
            checkedBaggageKg:
              fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST ? 40 : 20,
            seatSelectionFree:
              fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST,
            refundable: fc.cabinClass === CabinClass.BUSINESS || fc.cabinClass === CabinClass.FIRST,
            exchangeable: true,
            refundFee: '300000.00',
            exchangeFee: '360000.00',
            seatsCapacity: fc.seatsCapacity,
            seatsAvailable: fc.seatsCapacity,
            version: 0,
          }));

          await FlightFareClass.bulkCreate(fareClassRecords, { transaction: t });

          const seatRecords = generateSeatRecordsFromConfig(
            flightId,
            aircraftCapacity,
            aircraft.seatMapConfig,
          );
          await SeatInventory.bulkCreate(seatRecords, { transaction: t });
        }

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

    return createdFlights.map((f) => mapFlightToAdminDto(f, schedulePattern));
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
        details: [{ field: 'delayMinutes', reason: 'delayMinutes must be > 0 when status is DELAYED' }],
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

        const oldValues = {
          status: flight.status,
          delayMinutes: Number(flight.delayMinutes ?? 0),
          departureTime: flight.departureTime.toISOString(),
          arrivalTime: flight.arrivalTime.toISOString(),
        };

        const effectiveDelayMinutes =
          input.status === FlightStatus.DELAYED ? (input.delayMinutes ?? 0) : 0;

        let nextDepartureTime = flight.departureTime;
        let nextArrivalTime = flight.arrivalTime;

        if (input.newDepartureTime) {
          nextDepartureTime = new Date(input.newDepartureTime);
        } else if (input.status === FlightStatus.DELAYED && effectiveDelayMinutes > 0) {
          nextDepartureTime = new Date(flight.departureTime.getTime() + effectiveDelayMinutes * 60_000);
        }

        if (input.newArrivalTime) {
          nextArrivalTime = new Date(input.newArrivalTime);
        } else if (input.status === FlightStatus.DELAYED && effectiveDelayMinutes > 0) {
          nextArrivalTime = new Date(flight.arrivalTime.getTime() + effectiveDelayMinutes * 60_000);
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
