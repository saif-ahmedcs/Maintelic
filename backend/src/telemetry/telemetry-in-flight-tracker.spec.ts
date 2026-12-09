import { TelemetryInFlightTracker } from './telemetry-in-flight-tracker';

describe('TelemetryInFlightTracker', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('drains immediately when nothing is in flight', async () => {
    const tracker = new TelemetryInFlightTracker();

    await expect(tracker.drain(50)).resolves.toEqual({
      drained: true,
      remaining: 0,
    });
  });

  it('waits for a running handler and reports it drained once it settles', async () => {
    const tracker = new TelemetryInFlightTracker();
    let release!: () => void;
    const work = new Promise<void>((resolve) => {
      release = resolve;
    });
    void tracker.track(() => work);
    expect(tracker.size).toBe(1);

    let drained = false;
    const draining = tracker.drain(5000).then((result) => {
      drained = result.drained;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    release();
    await draining;

    expect(drained).toBe(true);
    expect(tracker.size).toBe(0);
  });

  it('also waits for handlers that start while draining', async () => {
    const tracker = new TelemetryInFlightTracker();
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    void tracker.track(
      () => new Promise<void>((resolve) => (releaseFirst = resolve)),
    );

    const draining = tracker.drain(5000);
    void tracker.track(
      () => new Promise<void>((resolve) => (releaseSecond = resolve)),
    );
    releaseFirst();
    await new Promise((resolve) => setImmediate(resolve));
    releaseSecond();

    await expect(draining).resolves.toEqual({ drained: true, remaining: 0 });
  });

  it('gives up after the timeout and reports how many are still running', async () => {
    const tracker = new TelemetryInFlightTracker();
    void tracker.track(() => new Promise<void>(() => undefined));

    await expect(tracker.drain(20)).resolves.toEqual({
      drained: false,
      remaining: 1,
    });
  });

  it('forgets a handler that fails and still propagates its error to the caller', async () => {
    const tracker = new TelemetryInFlightTracker();
    const failing = tracker.track(() => Promise.reject(new Error('boom')));

    await expect(failing).rejects.toThrow('boom');
    await expect(tracker.drain(50)).resolves.toEqual({
      drained: true,
      remaining: 0,
    });
    expect(tracker.size).toBe(0);
  });
});
