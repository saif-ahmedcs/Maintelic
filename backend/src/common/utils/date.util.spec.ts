import {
  runSpecInTimezone,
  TZ_UNDER_TEST_ENV,
} from '../../../test/utils/run-spec-in-timezone';
import { daysFromNow } from './date.util';

const HOST_ZONES = ['America/New_York', 'Africa/Cairo', 'Asia/Kolkata'];
const SPEC_FILE = 'src/common/utils/date.util.spec.ts';
const DAY_MS = 24 * 60 * 60 * 1000;

const zoneUnderTest = process.env[TZ_UNDER_TEST_ENV];

if (!zoneUnderTest) {
  describe.each(HOST_ZONES)(
    'daysFromNow — child process with TZ=%s',
    (zone) => {
      it(`passes when the host runs in ${zone}`, () => {
        runSpecInTimezone(zone, SPEC_FILE, 'jest.config.ts');
      }, 120_000);
    },
  );
} else {
  describe(`daysFromNow — host TZ ${zoneUnderTest}`, () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it.each([
      ['2026-03-05T12:00:00Z', 7],
      ['2026-10-28T12:00:00Z', 7],
      ['2026-04-20T12:00:00Z', 7],
      ['2026-10-25T12:00:00Z', 7],
      ['2026-03-01T00:00:00Z', 30],
      ['2026-12-03T09:30:15.250Z', 1],
      ['2026-12-03T09:30:15.250Z', 0],
    ])('from %s returns exactly %i x 24 hours later', (iso, days) => {
      jest.useFakeTimers({ now: new Date(iso) });

      expect(daysFromNow(days).getTime() - Date.now()).toBe(days * DAY_MS);
    });

    it('would be wrong with local-calendar arithmetic on a DST host (guards the regression)', () => {
      const observesDst = zoneUnderTest !== 'Asia/Kolkata';
      jest.useFakeTimers({ now: new Date('2026-03-05T12:00:00Z') });
      const local = new Date();
      local.setDate(local.getDate() + 60);
      const localHours = (local.getTime() - Date.now()) / (60 * 60 * 1000);

      expect(localHours === 1440).toBe(!observesDst);
      expect(daysFromNow(60).getTime() - Date.now()).toBe(60 * DAY_MS);
    });
  });
}
