
import { describe, expect, it } from 'vitest';
import type { Airport } from '../../src/database/index.js';
import {
  formatAirportDisplayLabel,
  formatTimezoneLabel,
  toAirportItem,
} from '../../src/modules/flight/airport.service.js';

describe('airport helpers (BE-06)', () => {
  const reference = new Date('2026-12-21T12:00:00.000Z');

  it('formats Vietnam timezone correctly', () => {
    expect(
      formatTimezoneLabel('Asia/Ho_Chi_Minh', reference),
    ).toBe('GMT+7');
  });

  it('formats international timezone correctly', () => {
    expect(
      formatTimezoneLabel('Asia/Tokyo', reference),
    ).toBe('GMT+9');
  });

  it('falls back to UTC for an invalid timezone', () => {
    expect(
      formatTimezoneLabel('Invalid/Timezone', reference),
    ).toBe('GMT+0');
  });

  it.each([
    'Hồ Chí Minh',
    'TP. Hồ Chí Minh',
    'TP Hồ Chí Minh',
  ])('formats city abbreviation for %s', (cityName) => {
    expect(
      formatAirportDisplayLabel(cityName, 'SGN'),
    ).toBe('TP.HCM (SGN)');
  });

  it('formats other airport display labels', () => {
    expect(
      formatAirportDisplayLabel('Hà Nội', 'HAN'),
    ).toBe('Hà Nội (HAN)');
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
