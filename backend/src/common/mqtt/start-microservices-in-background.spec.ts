import { Logger } from '@nestjs/common';
import { startMicroservicesInBackground } from './start-microservices-in-background';

describe('startMicroservicesInBackground', () => {
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not wait for a broker that never connects', async () => {
    const app = {
      startAllMicroservices: jest.fn(() => new Promise<void>(() => undefined)),
    };

    const pending = startMicroservicesInBackground(app);
    const outcome = await Promise.race([
      pending.then(() => 'blocked'),
      Promise.resolve('returned'),
    ]);

    expect(app.startAllMicroservices).toHaveBeenCalledTimes(1);
    expect(outcome).toBe('returned');
  });

  it('logs once the subscriber is connected', async () => {
    const app = { startAllMicroservices: jest.fn().mockResolvedValue([]) };

    await startMicroservicesInBackground(app);

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('connected to the broker'),
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('logs a start failure instead of rejecting (no unhandled rejection)', async () => {
    const app = {
      startAllMicroservices: jest.fn().mockRejectedValue(new Error('boom')),
    };

    await expect(startMicroservicesInBackground(app)).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to start'),
      expect.stringContaining('boom'),
    );
  });
});
