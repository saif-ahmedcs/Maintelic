import { Logger } from '@nestjs/common';
import { createGracefulShutdown } from './graceful-shutdown';

describe('createGracefulShutdown', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('stops intake, then drains in-flight readings, then closes the app, then exits 0', async () => {
    const order: string[] = [];
    const exit = jest.fn();
    const shutdown = createGracefulShutdown(
      {
        stopIntake: async () => void order.push('stopIntake'),
        drainInFlight: async () => void order.push('drain'),
        closeApp: async () => void order.push('close'),
      },
      { exit },
    );

    await shutdown('SIGTERM');

    expect(order).toEqual(['stopIntake', 'drain', 'close']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('still drains and closes when stopping intake fails, and exits 1', async () => {
    const order: string[] = [];
    const exit = jest.fn();
    const shutdown = createGracefulShutdown(
      {
        stopIntake: async () => {
          throw new Error('mqtt gone');
        },
        drainInFlight: async () => void order.push('drain'),
        closeApp: async () => void order.push('close'),
      },
      { exit },
    );

    await shutdown('SIGINT');

    expect(order).toEqual(['drain', 'close']);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('exits immediately on a second signal', async () => {
    const exit = jest.fn();
    let release!: () => void;
    const shutdown = createGracefulShutdown(
      {
        stopIntake: () => new Promise<void>((resolve) => (release = resolve)),
        drainInFlight: async () => undefined,
        closeApp: async () => undefined,
      },
      { exit },
    );

    const first = shutdown('SIGTERM');
    await shutdown('SIGTERM');
    expect(exit).toHaveBeenCalledWith(1);

    release();
    await first;
  });

  it('forces an exit when the steps hang past the watchdog', async () => {
    jest.useFakeTimers();
    const exit = jest.fn();
    const shutdown = createGracefulShutdown(
      {
        stopIntake: () => new Promise<void>(() => undefined),
        drainInFlight: async () => undefined,
        closeApp: async () => undefined,
      },
      { exit, forceExitAfterMs: 1000 },
    );

    void shutdown('SIGTERM');
    await jest.advanceTimersByTimeAsync(1001);

    expect(exit).toHaveBeenCalledWith(1);
  });
});
