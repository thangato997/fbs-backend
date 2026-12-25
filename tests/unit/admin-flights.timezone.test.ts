import { describe, expect, it } from 'vitest';
import {
  buildOccurrenceDates,
  zonedLocalToUtcDate,
} from '../../src/modules/admin/admin-flights.service.js';

describe('BE-24 admin flight timezone helpers', () => {
  it('resolves normal local times using the airport timezone', () => {
    expect(zonedLocalToUtcDate(2026, 12, 22, 1, 0, 0, 'Asia/Ho_Chi_Minh').toISOString()).toBe(
      '2026-12-21T18:00:00.000Z',
    );
  });

  it('normalizes a nonexistent DST local time to the first valid time after the gap', () => {
    expect(zonedLocalToUtcDate(2026, 3, 8, 2, 30, 0, 'America/New_York').toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
  });

  it('chooses the earlier UTC instant for an ambiguous DST local time', () => {
    expect(zonedLocalToUtcDate(2026, 11, 1, 1, 30, 0, 'America/New_York').toISOString()).toBe(
      '2026-11-01T05:30:00.000Z',
    );
  });

  it('does not silently truncate weekly recurrence after 366 days', () => {
    const occurrences = buildOccurrenceDates(
      new Date('2026-12-22T01:00:00+07:00'),
      new Date('2026-12-22T03:10:00+07:00'),
      'Asia/Ho_Chi_Minh',
      [2],
      '2027-12-31',
    );

    expect(occurrences).toHaveLength(54);
    expect(occurrences[occurrences.length - 1]?.localDate).toBe('2027-12-28');
  });

  it('still rejects batches over 180 occurrences', () => {
    expect(() =>
      buildOccurrenceDates(
        new Date('2026-01-01T01:00:00+07:00'),
        new Date('2026-01-01T03:00:00+07:00'),
        'Asia/Ho_Chi_Minh',
        [1, 2, 3, 4, 5, 6, 7],
        '2027-12-31',
      ),
    ).toThrow(/180/);
  });
});
