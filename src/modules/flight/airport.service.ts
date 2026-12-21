import { type Airport, airportRepository, toSafeId } from '../../database/index.js';

export interface AirportItem {
  id: number;
  codeIata: string;
  cityName: string;
  airportName: string;
  countryCode: string;
  timezone: string;
  timezoneLabel: string;
  displayLabel: string;
  isDomestic: boolean;
}

const CITY_DISPLAY_ABBREVIATIONS: Record<string, string> = {
  'hồ chí minh': 'TP.HCM',
  'tp. hồ chí minh': 'TP.HCM',
  'tp hồ chí minh': 'TP.HCM',
};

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

export function formatTimezoneLabel(timeZoneInput: string, referenceDate = new Date()): string {
  const timeZone = normalizeTimeZone(timeZoneInput);
  const rawOffset =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(referenceDate)
      .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  return rawOffset === 'GMT' ? 'GMT+0' : rawOffset;
}

export function formatAirportDisplayLabel(cityName: string, codeIata: string): string {
  const trimmedCity = cityName.trim();
  const normalizedCity = CITY_DISPLAY_ABBREVIATIONS[trimmedCity.toLowerCase()] ?? trimmedCity;
  return `${normalizedCity} (${codeIata})`;
}

export function toAirportItem(airport: Airport, referenceDate = new Date()): AirportItem {
  return {
    id: toSafeId(airport.id),
    codeIata: airport.codeIata,
    cityName: airport.cityName,
    airportName: airport.airportName,
    countryCode: airport.countryCode,
    timezone: airport.timezone,
    timezoneLabel: formatTimezoneLabel(airport.timezone, referenceDate),
    displayLabel: formatAirportDisplayLabel(airport.cityName, airport.codeIata),
    isDomestic: airport.countryCode.toUpperCase() === 'VN',
  };
}

export class AirportService {
  async searchAirports(query: string): Promise<AirportItem[]> {
    const airports = await airportRepository.searchByKeyword(query);
    const now = new Date();
    return airports.map((airport) => toAirportItem(airport, now));
  }
}

export const airportService = new AirportService();
