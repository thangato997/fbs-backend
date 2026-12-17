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
