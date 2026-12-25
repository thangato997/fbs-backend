import { describe, expect, it } from 'vitest';
import {
  classifyDepartureTimeSlot,
  computeDayOffset,
  formatAirportEndpointInfo,
  getUtcBoundsForLocalDate,
} from '../../src/modules/flight/flight-search.timezone.js';

describe('flight-search.timezone', () => {
  it('computes exact UTC bounds for a local calendar date in Asia/Ho_Chi_Minh (+07:00)', () => {
    const { startUtc, endUtcExclusive } = getUtcBoundsForLocalDate(
      '2026-12-25',
      'Asia/Ho_Chi_Minh',
    );
    expect(startUtc.toISOString()).toBe('2026-12-24T17:00:00.000Z');
    expect(endUtcExclusive.toISOString()).toBe('2026-12-25T17:00:00.000Z');
  });

  it('handles DST transition day bounds in America/New_York', () => {
    // 2026-03-08 is US spring-forward day (23-hour day in America/New_York)
    const { startUtc, endUtcExclusive } = getUtcBoundsForLocalDate(
      '2026-03-08',
      'America/New_York',
    );
    expect(startUtc.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(endUtcExclusive.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('computes dayOffset across midnight and across timezones', () => {
    // Same local day: 07:00+07 -> 09:10+07
    expect(
      computeDayOffset(
        new Date('2026-12-25T00:00:00.000Z'),
        'Asia/Ho_Chi_Minh',
        new Date('2026-12-25T02:10:00.000Z'),
        'Asia/Ho_Chi_Minh',
      ),
    ).toBe(0);

    // Crosses local midnight: 23:30+07 (16:30Z) -> 01:40+07 next day (18:40Z)
    expect(
      computeDayOffset(
        new Date('2026-12-25T16:30:00.000Z'),
        'Asia/Ho_Chi_Minh',
        new Date('2026-12-25T18:40:00.000Z'),
        'Asia/Ho_Chi_Minh',
      ),
    ).toBe(1);

    // Cross-timezone: 22:00+07 (15:00Z) SGN -> 01:00+08 next day (17:00Z) SIN
    expect(
      computeDayOffset(
        new Date('2026-12-25T15:00:00.000Z'),
        'Asia/Ho_Chi_Minh',
        new Date('2026-12-25T17:00:00.000Z'),
        'Asia/Singapore',
      ),
    ).toBe(1);
  });

  it('classifies local departure time slots accurately', () => {
    // 05:59 +07 = 22:59Z previous day -> EARLY_MORNING
    expect(
      classifyDepartureTimeSlot(new Date('2026-12-24T22:59:00.000Z'), 'Asia/Ho_Chi_Minh'),
    ).toBe('EARLY_MORNING');
    // 06:00 +07 = 23:00Z previous day -> MORNING
    expect(
      classifyDepartureTimeSlot(new Date('2026-12-24T23:00:00.000Z'), 'Asia/Ho_Chi_Minh'),
    ).toBe('MORNING');
    // 12:00 +07 = 05:00Z -> AFTERNOON
    expect(
      classifyDepartureTimeSlot(new Date('2026-12-25T05:00:00.000Z'), 'Asia/Ho_Chi_Minh'),
    ).toBe('AFTERNOON');
    // 18:00 +07 = 11:00Z -> EVENING
    expect(
      classifyDepartureTimeSlot(new Date('2026-12-25T11:00:00.000Z'), 'Asia/Ho_Chi_Minh'),
    ).toBe('EVENING');
  });

  it('formats AirportEndpointInfo in vi and en locales', () => {
    const airport = {
      codeIata: 'SGN',
      cityName: 'Hồ Chí Minh',
      airportName: 'Tân Sơn Nhất',
      timezone: 'Asia/Ho_Chi_Minh',
      terminal: 'T1',
    };
    const utcDate = new Date('2026-12-10T00:00:00.000Z'); // Thu 10/12/2026 07:00+07

    const viInfo = formatAirportEndpointInfo({
      airport,
      utcDate,
      dayOffset: 0,
      locale: 'vi',
    });
    expect(viInfo).toEqual({
      airportCode: 'SGN',
      cityName: 'Hồ Chí Minh',
      airportName: 'Tân Sơn Nhất',
      terminal: 'T1',
      localDateTime: '2026-12-10T07:00:00+07:00',
      utcDateTime: '2026-12-10T00:00:00.000Z',
      displayTime: '07:00',
      displayDate: 'T5, 10/12/2026',
      timezoneLabel: 'GMT+7',
      dayOffset: 0,
    });

    const enInfo = formatAirportEndpointInfo({
      airport,
      utcDate,
      dayOffset: 1,
      locale: 'en',
    });
    expect(enInfo.displayDate).toBe('Thu, 10/12/2026');
    expect(enInfo.dayOffset).toBe(1);
  });
});
