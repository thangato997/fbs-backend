import type { DepartureTimeSlot } from './flight-search.schema.js';

export type SupportedLocale = 'vi' | 'en';

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday .. 6 = Saturday
  offsetMinutes: number;
  dateKey: string; // YYYY-MM-DD
}

export interface AirportEndpointInput {
  codeIata: string;
  cityName: string;
  airportName: string;
  timezone: string;
  terminal: string | null;
}

export interface AirportEndpointInfoDto {
  airportCode: string;
  cityName: string;
  airportName: string;
  terminal: string | null;
  localDateTime: string;
  utcDateTime: string;
  displayTime: string;
  displayDate: string;
  timezoneLabel: string;
  dayOffset: number;
}

const VI_WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const;
const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function extractPartNumber(
  parts: Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): number {
  const found = parts.find((part) => part.type === type);
  if (!found) {
    throw new Error(`Missing date part "${type}" from Intl.DateTimeFormat`);
  }
  return Number(found.value);
}

export function getLocalDateTimeParts(utcDate: Date, timeZone: string): LocalDateTimeParts {
  const parts = getFormatter(timeZone).formatToParts(utcDate);
  const year = extractPartNumber(parts, 'year');
  const month = extractPartNumber(parts, 'month');
  const day = extractPartNumber(parts, 'day');
  const rawHour = extractPartNumber(parts, 'hour');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = extractPartNumber(parts, 'minute');
  const second = extractPartNumber(parts, 'second');

  const utcSecondsMs = Math.floor(utcDate.getTime() / 1000) * 1000;
  const localAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsetMinutes = Math.round((localAsUtcMs - utcSecondsMs) / 60_000);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday,
    offsetMinutes,
    dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
  };
}

export function formatIsoOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return `${sign}${pad2(hours)}:${pad2(minutes)}`;
}

export function formatTimezoneLabel(offsetMinutes: number): string {
  if (offsetMinutes === 0) {
    return 'GMT+0';
  }
  const sign = offsetMinutes > 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return minutes === 0 ? `GMT${sign}${hours}` : `GMT${sign}${hours}:${pad2(minutes)}`;
}

function localMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  const targetAsUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const firstGuess = getLocalDateTimeParts(new Date(targetAsUtcMs), timeZone);
  const candidateMs = targetAsUtcMs - firstGuess.offsetMinutes * 60_000;
  const refined = getLocalDateTimeParts(new Date(candidateMs), timeZone);
  return new Date(targetAsUtcMs - refined.offsetMinutes * 60_000);
}

/**
 * Converts a local calendar date (YYYY-MM-DD) in an airport's IANA timezone
 * into a half-open UTC interval `[startUtc, endUtcExclusive)`.
 */
export function getUtcBoundsForLocalDate(
  localDate: string,
  timeZone: string,
): { startUtc: Date; endUtcExclusive: Date } {
  const [yearStr, monthStr, dayStr] = localDate.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  const startUtc = localMidnightToUtc(year, month, day, timeZone);
  const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
  const endUtcExclusive = localMidnightToUtc(
    nextDay.getUTCFullYear(),
    nextDay.getUTCMonth() + 1,
    nextDay.getUTCDate(),
    timeZone,
  );

  return { startUtc, endUtcExclusive };
}

/**
 * Computes calendar day offset between arrival local date and departure local date.
 */
export function computeDayOffset(
  departureUtc: Date,
  departureTimeZone: string,
  arrivalUtc: Date,
  arrivalTimeZone: string,
): number {
  const dep = getLocalDateTimeParts(departureUtc, departureTimeZone);
  const arr = getLocalDateTimeParts(arrivalUtc, arrivalTimeZone);

  const depDayMs = Date.UTC(dep.year, dep.month - 1, dep.day);
  const arrDayMs = Date.UTC(arr.year, arr.month - 1, arr.day);
  return Math.round((arrDayMs - depDayMs) / 86_400_000);
}

export function classifyDepartureTimeSlot(
  departureUtc: Date,
  departureTimeZone: string,
): DepartureTimeSlot {
  const { hour } = getLocalDateTimeParts(departureUtc, departureTimeZone);
  if (hour < 6) {
    return 'EARLY_MORNING';
  }
  if (hour < 12) {
    return 'MORNING';
  }
  if (hour < 18) {
    return 'AFTERNOON';
  }
  return 'EVENING';
}

export function formatAirportEndpointInfo(params: {
  airport: AirportEndpointInput;
  utcDate: Date;
  dayOffset: number;
  locale?: SupportedLocale;
}): AirportEndpointInfoDto {
  const { airport, utcDate, dayOffset, locale = 'vi' } = params;
  const local = getLocalDateTimeParts(utcDate, airport.timezone);
  const weekdayLabel =
    locale === 'en'
      ? (EN_WEEKDAYS[local.weekday] ?? 'Sun')
      : (VI_WEEKDAYS[local.weekday] ?? 'CN');

  const displayTime = `${pad2(local.hour)}:${pad2(local.minute)}`;
  const displayDate = `${weekdayLabel}, ${pad2(local.day)}/${pad2(local.month)}/${local.year}`;
  const localDateTime = `${local.dateKey}T${displayTime}:${pad2(local.second)}${formatIsoOffset(local.offsetMinutes)}`;

  return {
    airportCode: airport.codeIata,
    cityName: airport.cityName,
    airportName: airport.airportName,
    terminal: airport.terminal,
    localDateTime,
    utcDateTime: utcDate.toISOString(),
    displayTime,
    displayDate,
    timezoneLabel: formatTimezoneLabel(local.offsetMinutes),
    dayOffset,
  };
}
