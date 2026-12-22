const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
const departureFormatters = new Map<string, Intl.DateTimeFormat>();

function getOffsetFormatter(timeZoneInput: string | undefined): {
  timeZone: string;
  formatter: Intl.DateTimeFormat;
} {
  if (timeZoneInput) {
    const cached = offsetFormatters.get(timeZoneInput);
    if (cached) {
      return { timeZone: timeZoneInput, formatter: cached };
    }
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZoneInput,
        timeZoneName: 'shortOffset',
      });
      offsetFormatters.set(timeZoneInput, formatter);
      return { timeZone: timeZoneInput, formatter };
    } catch {
      // Fall through to UTC without caching invalid timezone strings.
    }
  }

  let utcFormatter = offsetFormatters.get('UTC');
  if (!utcFormatter) {
    utcFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      timeZoneName: 'shortOffset',
    });
    offsetFormatters.set('UTC', utcFormatter);
  }
  return { timeZone: 'UTC', formatter: utcFormatter };
}

function getDepartureFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = departureFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    departureFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function normalizeTimeZone(timeZone: string | undefined): string {
  return getOffsetFormatter(timeZone).timeZone;
}

export function formatTimezoneLabel(
  timeZoneInput: string | undefined,
  referenceDate = new Date(),
): string {
  const { formatter } = getOffsetFormatter(timeZoneInput);
  const rawOffset =
    formatter.formatToParts(referenceDate).find((part) => part.type === 'timeZoneName')?.value ??
    'GMT';
  return rawOffset === 'GMT' ? 'GMT+0' : rawOffset;
}

export function formatDateTimeInTimeZone(
  date: Date,
  timeZoneInput: string | undefined,
): { departureLocal: string; departureDateLabel: string; timezoneLabel: string } {
  const { timeZone, formatter: offsetFormatter } = getOffsetFormatter(timeZoneInput);
  const dateParts = getDepartureFormatter(timeZone).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    dateParts.find((candidate) => candidate.type === type)?.value ?? '';
  const rawOffset =
    offsetFormatter.formatToParts(date).find((candidate) => candidate.type === 'timeZoneName')
      ?.value ?? 'GMT';
  const timezoneLabel = rawOffset === 'GMT' ? 'GMT+0' : rawOffset;
  return {
    departureLocal: `${part('hour')}:${part('minute')}`,
    departureDateLabel: `${part('day')}/${part('month')}/${part('year')}`,
    timezoneLabel,
  };
}
