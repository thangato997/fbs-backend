import { describe, expect, it } from 'vitest';
import type { Airport } from '../../src/database/index.js';
import {
  formatDateTimeInTimeZone,
  normalizeTimeZone,
} from '../../src/modules/common/timezone.js';
import {
  formatAirportDisplayLabel,
  formatTimezoneLabel,
  toAirportItem,
} from '../../src/modules/flight/airport.service.js';

describe('airport helpers (BE-06)', () => {
  const reference = new Date('2026-12-21T12:00:00.000Z');

  it('formats Vietnam timezone correctly', () => {
    expect(formatTimezoneLabel('Asia/Ho_Chi_Minh', reference)).toBe('GMT+7');
  });

  it('formats international timezone correctly', () => {
    expect(formatTimezoneLabel('Asia/Tokyo', reference)).toBe('GMT+9');
  });

  it('formats negative and half-hour offsets using fixed dates', () => {
    expect(formatTimezoneLabel('America/New_York', new Date('2026-01-15T12:00:00.000Z'))).toBe(
      'GMT-5',
    );
    expect(formatTimezoneLabel('America/New_York', new Date('2026-07-15T12:00:00.000Z'))).toBe(
      'GMT-4',
    );
    expect(formatTimezoneLabel('Asia/Kolkata', new Date('2026-12-21T12:00:00.000Z'))).toBe(
      'GMT+5:30',
    );
    expect(formatTimezoneLabel('America/St_Johns', new Date('2026-01-15T12:00:00.000Z'))).toBe(
      'GMT-3:30',
    );
  });

  it('falls back to UTC for invalid or missing timezones', () => {
    expect(normalizeTimeZone(undefined)).toBe('UTC');
    expect(normalizeTimeZone('Invalid/Timezone')).toBe('UTC');
    expect(formatTimezoneLabel('Invalid/Timezone', reference)).toBe('GMT+0');
  });

  it('formats date/time consistently in the shared timezone helper', () => {
    expect(formatDateTimeInTimeZone(new Date('2026-01-15T12:00:00.000Z'), 'America/New_York')).toEqual(
      {
        departureLocal: '07:00',
        departureDateLabel: '15/01/2026',
        timezoneLabel: 'GMT-5',
      },
    );
    expect(formatDateTimeInTimeZone(new Date('2026-12-21T12:00:00.000Z'), 'Asia/Kolkata')).toEqual({
      departureLocal: '17:30',
      departureDateLabel: '21/12/2026',
      timezoneLabel: 'GMT+5:30',
    });
  });

  it.each(['Hồ Chí Minh', 'TP. Hồ Chí Minh', 'TP Hồ Chí Minh', '  TP.   Hồ   Chí   Minh  '])(
    'formats city abbreviation for %s',
    (cityName) => {
      expect(formatAirportDisplayLabel(cityName, 'SGN')).toBe('TP.HCM (SGN)');
    },
  );

  it.each(['__proto__', 'constructor', 'toString'])(
    'handles prototype-key city name safely: %s',
    (cityName) => {
      expect(formatAirportDisplayLabel(cityName, 'TST')).toBe(`${cityName} (TST)`);
    },
  );

  it('formats other airport display labels', () => {
    expect(formatAirportDisplayLabel('Hà Nội', 'HAN')).toBe('Hà Nội (HAN)');
  });

  it('maps a domestic airport to the AirportItem contract', () => {
    const airport = {
      id: 1,
      codeIata: 'SGN',
      cityName: 'TP. Hồ Chí Minh',
      airportName: 'Sân bay Quốc tế Tân Sơn Nhất',
      countryCode: 'VN',
      timezone: 'Asia/Ho_Chi_Minh',
    } as unknown as Airport;

    expect(toAirportItem(airport, reference)).toEqual({
      id: 1,
      codeIata: 'SGN',
      cityName: 'TP. Hồ Chí Minh',
      airportName: 'Sân bay Quốc tế Tân Sơn Nhất',
      countryCode: 'VN',
      timezone: 'Asia/Ho_Chi_Minh',
      timezoneLabel: 'GMT+7',
      displayLabel: 'TP.HCM (SGN)',
      isDomestic: true,
    });
  });

  it('converts mysql2 BIGINT string IDs to safe numbers', () => {
    const airport = {
      id: '42',
      codeIata: 'DAD',
      cityName: 'Đà Nẵng',
      airportName: 'Cảng hàng không quốc tế Đà Nẵng',
      countryCode: 'VN',
      timezone: 'Asia/Ho_Chi_Minh',
    } as unknown as Airport;

    const mapped = toAirportItem(airport, reference);
    expect(mapped.id).toBe(42);
    expect(typeof mapped.id).toBe('number');
  });

  it('identifies international airports', () => {
    const airport = {
      id: 2,
      codeIata: 'NRT',
      cityName: 'Tokyo',
      airportName: 'Narita International Airport',
      countryCode: 'JP',
      timezone: 'Asia/Tokyo',
    } as unknown as Airport;

    expect(toAirportItem(airport, reference)).toMatchObject({
      timezoneLabel: 'GMT+9',
      displayLabel: 'Tokyo (NRT)',
      isDomestic: false,
    });
  });
});
