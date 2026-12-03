import { describe, expect, it } from 'vitest';
import {
  plantDayBounds,
  plantDayEndInclusiveIso,
  plantDayStartIso,
} from './plantDay';

const HOUR_MS = 3_600_000;

function bounds(date: string, timeZone: string) {
  const result = plantDayBounds(date, timeZone);
  if (!result) {
    throw new Error(`expected bounds for ${date}`);
  }
  return {
    start: result.start.toISOString(),
    endExclusive: result.endExclusive.toISOString(),
    hours: (result.endExclusive.getTime() - result.start.getTime()) / HOUR_MS,
  };
}

/** ISO 8601 UTC instant (up to 6 fractional digits) as microseconds since epoch. */
function toMicros(iso: string): bigint {
  const match = /^(.+?)(?:\.(\d{1,6}))?Z$/.exec(iso);
  if (!match) {
    throw new Error(`unexpected ISO string ${iso}`);
  }
  const seconds = BigInt(Date.parse(`${match[1]}Z`)) * 1000n;
  return seconds + BigInt((match[2] ?? '').padEnd(6, '0'));
}

/** What the backend does: createdAt >= dateFrom AND createdAt <= dateTo. */
function inRange(createdAt: string, dateFrom: string, dateTo: string) {
  const instant = toMicros(createdAt);
  return instant >= toMicros(dateFrom) && instant <= toMicros(dateTo);
}

function nextDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + 1))
    .toISOString()
    .slice(0, 10);
}

function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

describe('plantDayBounds', () => {
  describe('UTC', () => {
    it('covers exactly 00:00 UTC to the next 00:00 UTC', () => {
      expect(bounds('2026-10-21', 'UTC')).toEqual({
        start: '2026-10-21T00:00:00.000Z',
        endExclusive: '2026-10-22T00:00:00.000Z',
        hours: 24,
      });
    });

    it('rolls the exclusive end over month, year and leap-day boundaries', () => {
      expect(bounds('2026-12-31', 'UTC').endExclusive).toBe(
        '2027-01-01T00:00:00.000Z',
      );
      expect(bounds('2026-02-28', 'UTC').endExclusive).toBe(
        '2026-03-01T00:00:00.000Z',
      );
      expect(bounds('2028-02-29', 'UTC').endExclusive).toBe(
        '2028-03-01T00:00:00.000Z',
      );
    });

    it('defaults to the plant timezone (UTC under test)', () => {
      expect(plantDayBounds('2026-10-21')?.start.toISOString()).toBe(
        '2026-10-21T00:00:00.000Z',
      );
    });
  });

  describe('non-UTC timezones', () => {
    it('starts the day at the UTC instant that is local midnight in Africa/Cairo (UTC+3 in summer)', () => {
      expect(bounds('2026-10-21', 'Africa/Cairo')).toEqual({
        start: '2026-10-20T21:00:00.000Z',
        endExclusive: '2026-10-21T21:00:00.000Z',
        hours: 24,
      });
    });

    it('uses the standard-time offset in winter (UTC+2)', () => {
      expect(bounds('2026-01-15', 'Africa/Cairo').start).toBe(
        '2026-01-14T22:00:00.000Z',
      );
    });

    it('handles half-hour and extreme offsets in both directions', () => {
      expect(bounds('2026-10-21', 'Asia/Kolkata').start).toBe(
        '2026-10-20T18:30:00.000Z',
      );
      expect(bounds('2026-10-21', 'Pacific/Kiritimati').start).toBe(
        '2026-10-20T10:00:00.000Z',
      );
      expect(bounds('2026-10-21', 'Pacific/Pago_Pago').start).toBe(
        '2026-10-21T11:00:00.000Z',
      );
      expect(bounds('2026-10-21', 'America/New_York').start).toBe(
        '2026-10-21T04:00:00.000Z',
      );
    });
  });

  describe('daylight saving transitions', () => {
    it('America/New_York spring forward is a 23-hour day', () => {
      expect(bounds('2026-03-08', 'America/New_York')).toEqual({
        start: '2026-03-08T05:00:00.000Z',
        endExclusive: '2026-03-09T04:00:00.000Z',
        hours: 23,
      });
    });

    it('America/New_York fall back is a 25-hour day', () => {
      expect(bounds('2026-11-01', 'America/New_York')).toEqual({
        start: '2026-11-01T04:00:00.000Z',
        endExclusive: '2026-11-02T05:00:00.000Z',
        hours: 25,
      });
    });

    it('Africa/Cairo spring forward at 00:00 starts the day at the transition, not an hour early', () => {
      // 2026-04-24 00:00 does not exist in Cairo: clocks jump straight to 01:00.
      expect(bounds('2026-04-24', 'Africa/Cairo')).toEqual({
        start: '2026-04-23T22:00:00.000Z',
        endExclusive: '2026-04-24T21:00:00.000Z',
        hours: 23,
      });
    });

    it('Africa/Cairo fall back at 24:00 gives a 25-hour day', () => {
      expect(bounds('2026-10-29', 'Africa/Cairo')).toEqual({
        start: '2026-10-28T21:00:00.000Z',
        endExclusive: '2026-10-29T22:00:00.000Z',
        hours: 25,
      });
    });

    it('America/Sao_Paulo 2018 spring forward at 00:00 is a 23-hour day', () => {
      expect(bounds('2018-11-04', 'America/Sao_Paulo')).toEqual({
        start: '2018-11-04T03:00:00.000Z',
        endExclusive: '2018-11-05T02:00:00.000Z',
        hours: 23,
      });
    });

    it('Pacific/Apia skipped 2011-12-30 entirely, so that day is an empty interval', () => {
      const day = bounds('2011-12-30', 'Pacific/Apia');
      expect(day.hours).toBe(0);
      expect(day.start).toBe('2011-12-30T10:00:00.000Z');
      expect(bounds('2011-12-31', 'Pacific/Apia').start).toBe(day.endExclusive);
    });

    it.each([
      'UTC',
      'Africa/Cairo',
      'America/New_York',
      'Europe/London',
      'Asia/Kolkata',
      'Australia/Lord_Howe',
      'America/Sao_Paulo',
    ])(
      'tiles every day of 2026 in %s with no gap or overlap and every instant on its own local date',
      (timeZone) => {
        let date = '2026-01-01';
        let previousEnd: string | null = null;

        while (date < '2027-01-01') {
          const day = plantDayBounds(date, timeZone)!;
          if (previousEnd !== null) {
            expect(day.start.toISOString()).toBe(previousEnd);
          }
          expect(day.endExclusive.getTime()).toBeGreaterThan(
            day.start.getTime(),
          );
          expect(localDate(day.start, timeZone)).toBe(date);
          expect(
            localDate(new Date(day.endExclusive.getTime() - 1), timeZone),
          ).toBe(date);
          expect(localDate(day.endExclusive, timeZone)).toBe(nextDate(date));

          previousEnd = day.endExclusive.toISOString();
          date = nextDate(date);
        }
      },
    );
  });

  describe('empty and invalid input', () => {
    it.each([
      '',
      '2026-02-30',
      '2026-13-01',
      '2026-1-5',
      '21/10/2026',
      '2026-10-21T00:00:00Z',
    ])('returns null for %j', (value) => {
      expect(plantDayBounds(value, 'UTC')).toBeNull();
      expect(plantDayStartIso(value, 'UTC')).toBeUndefined();
      expect(plantDayEndInclusiveIso(value, 'UTC')).toBeUndefined();
    });

    it('rejects an unknown timezone instead of silently using UTC', () => {
      expect(() => plantDayBounds('2026-10-21', 'Not/AZone')).toThrow(
        RangeError,
      );
    });
  });
});

describe('plantDayStartIso / plantDayEndInclusiveIso', () => {
  it('returns the inclusive-lower and inclusive-upper bounds the API expects (UTC)', () => {
    expect(plantDayStartIso('2026-10-21', 'UTC')).toBe(
      '2026-10-21T00:00:00.000Z',
    );
    expect(plantDayEndInclusiveIso('2026-10-21', 'UTC')).toBe(
      '2026-10-21T23:59:59.999999Z',
    );
  });

  it('returns the plant-local day expressed in UTC (Africa/Cairo)', () => {
    expect(plantDayStartIso('2026-10-21', 'Africa/Cairo')).toBe(
      '2026-10-20T21:00:00.000Z',
    );
    expect(plantDayEndInclusiveIso('2026-10-21', 'Africa/Cairo')).toBe(
      '2026-10-21T20:59:59.999999Z',
    );
  });

  it('keeps the upper bound one microsecond short of the next day across a DST change', () => {
    expect(plantDayEndInclusiveIso('2026-03-08', 'America/New_York')).toBe(
      '2026-03-09T03:59:59.999999Z',
    );
    expect(plantDayEndInclusiveIso('2026-11-01', 'America/New_York')).toBe(
      '2026-11-02T04:59:59.999999Z',
    );
  });

  describe('records around midnight (backend: createdAt >= dateFrom AND createdAt <= dateTo)', () => {
    const timeZone = 'Africa/Cairo';
    const from = plantDayStartIso('2026-10-21', timeZone)!;
    const to = plantDayEndInclusiveIso('2026-10-21', timeZone)!;

    it('includes the first instant of the plant day and excludes the one before', () => {
      expect(inRange('2026-10-20T21:00:00.000000Z', from, to)).toBe(true);
      expect(inRange('2026-10-20T20:59:59.999999Z', from, to)).toBe(false);
    });

    it('includes the last microsecond of the plant day and excludes the next day midnight', () => {
      expect(inRange('2026-10-21T20:59:59.999999Z', from, to)).toBe(true);
      expect(inRange('2026-10-21T20:59:59.999500Z', from, to)).toBe(true);
      expect(inRange('2026-10-21T21:00:00.000000Z', from, to)).toBe(false);
    });

    it('includes records that a UTC-day filter would have wrongly dropped or added', () => {
      // 2026-10-21 00:30 Cairo is still 2026-10-20 in UTC.
      expect(inRange('2026-10-20T21:30:00.000Z', from, to)).toBe(true);
      // 2026-10-21 23:30 Cairo is 20:30 UTC, still inside the Cairo day.
      expect(inRange('2026-10-21T20:30:00.000Z', from, to)).toBe(true);
      // 2026-10-22 00:30 Cairo is 2026-10-21 in UTC but belongs to the next day.
      expect(inRange('2026-10-21T21:30:00.000Z', from, to)).toBe(false);
    });

    it('has no gap between consecutive plant days: every instant lands in exactly one', () => {
      const days = ['2026-10-20', '2026-10-21', '2026-10-22'].map((date) => ({
        from: plantDayStartIso(date, timeZone)!,
        to: plantDayEndInclusiveIso(date, timeZone)!,
      }));

      for (const instant of [
        '2026-10-20T21:00:00.000000Z',
        '2026-10-21T20:59:59.999000Z',
        '2026-10-21T20:59:59.999999Z',
        '2026-10-21T21:00:00.000000Z',
        '2026-10-21T21:00:00.000001Z',
      ]) {
        const matches = days.filter((day) =>
          inRange(instant, day.from, day.to),
        );
        expect(matches).toHaveLength(1);
      }
    });

    it('selects a 23-hour and a 25-hour DST day exactly', () => {
      const cairoSpring = {
        from: plantDayStartIso('2026-04-24', timeZone)!,
        to: plantDayEndInclusiveIso('2026-04-24', timeZone)!,
      };
      // 23:30 Thursday 23 April (+2) is the previous day; 01:00 Friday (+3) is the first of the 24th.
      expect(
        inRange('2026-04-23T21:30:00.000Z', cairoSpring.from, cairoSpring.to),
      ).toBe(false);
      expect(
        inRange('2026-04-23T22:00:00.000Z', cairoSpring.from, cairoSpring.to),
      ).toBe(true);
      expect(
        inRange('2026-04-24T21:00:00.000Z', cairoSpring.from, cairoSpring.to),
      ).toBe(false);

      const cairoFall = {
        from: plantDayStartIso('2026-10-29', timeZone)!,
        to: plantDayEndInclusiveIso('2026-10-29', timeZone)!,
      };
      // The repeated 23:00-24:00 hour on 29 October is still the 29th.
      expect(
        inRange('2026-10-29T21:30:00.000Z', cairoFall.from, cairoFall.to),
      ).toBe(true);
      expect(
        inRange('2026-10-29T22:00:00.000Z', cairoFall.from, cairoFall.to),
      ).toBe(false);
    });
  });

  describe('existing date range behaviour', () => {
    it('spans from the start of the From day to the end of the To day, inclusive of both days', () => {
      const from = plantDayStartIso('2026-10-19', 'Africa/Cairo')!;
      const to = plantDayEndInclusiveIso('2026-10-21', 'Africa/Cairo')!;

      expect(from).toBe('2026-10-18T21:00:00.000Z');
      expect(to).toBe('2026-10-21T20:59:59.999999Z');
      expect(inRange('2026-10-18T21:00:00.000000Z', from, to)).toBe(true);
      expect(inRange('2026-10-20T12:00:00.000000Z', from, to)).toBe(true);
      expect(inRange('2026-10-18T20:59:59.999999Z', from, to)).toBe(false);
      expect(inRange('2026-10-21T21:00:00.000000Z', from, to)).toBe(false);
    });

    it('treats the same From and To date as a single day', () => {
      expect(plantDayStartIso('2026-10-21', 'Africa/Cairo')).toBe(
        bounds('2026-10-21', 'Africa/Cairo').start,
      );
      expect(plantDayEndInclusiveIso('2026-10-21', 'Africa/Cairo')).toBe(
        '2026-10-21T20:59:59.999999Z',
      );
    });

    it('applies each bound independently when only one is chosen', () => {
      expect(plantDayStartIso('2026-10-21', 'UTC')).toBeDefined();
      expect(plantDayStartIso('', 'UTC')).toBeUndefined();
      expect(plantDayEndInclusiveIso('', 'UTC')).toBeUndefined();
    });
  });
});
