import { PLANT_TIMEZONE } from './timezone';

export interface PlantDayBounds {
  start: Date;
  endExclusive: Date;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const MS_PER_HOUR = 3_600_000;

const SEARCH_MARGIN_MS = 48 * MS_PER_HOUR;

const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>();

function dayKeyFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dayKeyFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    });
    dayKeyFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function localDayKey(ms: number, timeZone: string): number {
  const parts = dayKeyFormatter(timeZone).formatToParts(new Date(ms));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return part('year') * 10_000 + part('month') * 100 + part('day');
}

function parseDateOnly(
  value: string,
): { year: number; month: number; day: number } | null {
  const match = DATE_ONLY.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function firstInstantOnOrAfterDay(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): number {
  const dayKey = year * 10_000 + month * 100 + day;
  const naive = Date.UTC(year, month - 1, day);

  let low = naive - SEARCH_MARGIN_MS;
  let high = naive + SEARCH_MARGIN_MS;

  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2);
    if (localDayKey(mid, timeZone) >= dayKey) {
      high = mid;
    } else {
      low = mid;
    }
  }
  return high;
}

export function plantDayBounds(
  date: string,
  timeZone: string = PLANT_TIMEZONE,
): PlantDayBounds | null {
  const parsed = parseDateOnly(date);
  if (!parsed) {
    return null;
  }

  const next = new Date(
    Date.UTC(parsed.year, parsed.month - 1, parsed.day + 1),
  );
  const startOfDay = (year: number, month: number, day: number) =>
    new Date(firstInstantOnOrAfterDay(year, month, day, timeZone));

  return {
    start: startOfDay(parsed.year, parsed.month, parsed.day),
    endExclusive: startOfDay(
      next.getUTCFullYear(),
      next.getUTCMonth() + 1,
      next.getUTCDate(),
    ),
  };
}

export function plantDayStartIso(
  date: string,
  timeZone: string = PLANT_TIMEZONE,
): string | undefined {
  return plantDayBounds(date, timeZone)?.start.toISOString();
}

export function plantDayEndInclusiveIso(
  date: string,
  timeZone: string = PLANT_TIMEZONE,
): string | undefined {
  const bounds = plantDayBounds(date, timeZone);
  if (!bounds) {
    return undefined;
  }
  const lastMillisecond = new Date(bounds.endExclusive.getTime() - 1);
  return lastMillisecond.toISOString().replace(/\.(\d{3})Z$/, '.$1999Z');
}
