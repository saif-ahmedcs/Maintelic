import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

/**
 * Set on the child process that actually executes the timezone-sensitive
 * assertions. Specs use it to tell "outer" (spawns children) from "inner"
 * (runs the assertions).
 */
export const TZ_UNDER_TEST_ENV = 'TIMESTAMP_TEST_TZ';

/**
 * Re-runs one spec file in a child Jest process whose real process time zone
 * is `zone`.
 *
 * Why a child process: the host time zone is read from the real
 * `process.env.TZ` when the process starts. Jest gives each test file a
 * sandboxed copy of `process.env`, so assigning `process.env.TZ` inside a test
 * never changes `Date` behaviour. Spawning is the only way to run assertions
 * under a non-UTC host zone without touching the global Jest configuration.
 *
 * Throws, with the child's output, when the child run fails.
 */
export function runSpecInTimezone(
  zone: string,
  specFile: string,
  jestConfigFile: string,
): void {
  const backendRoot = path.resolve(__dirname, '../..');
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('jest/bin/jest'),
      '--config',
      path.resolve(backendRoot, jestConfigFile),
      '--runInBand',
      '--colors=false',
      '--runTestsByPath',
      path.resolve(backendRoot, specFile),
    ],
    {
      cwd: backendRoot,
      encoding: 'utf8',
      timeout: 170_000,
      env: { ...process.env, TZ: zone, [TZ_UNDER_TEST_ENV]: zone },
    },
  );

  if (result.status !== 0) {
    throw new Error(
      `Child Jest run under TZ=${zone} failed (exit ${String(result.status)}).\n` +
        `${result.stdout}\n${result.stderr}`,
    );
  }
}
