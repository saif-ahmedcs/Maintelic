import { stopMqttIntake } from './stop-mqtt-intake';

describe('stopMqttIntake', () => {
  it('ends the client gracefully (not forced) and resolves when it has closed', async () => {
    const end = jest.fn((_force: boolean, _opts: object, cb: () => void) =>
      cb(),
    );

    await stopMqttIntake({ unwrap: () => ({ end }) as never });

    expect(end).toHaveBeenCalledWith(false, {}, expect.any(Function));
  });

  it('returns quietly when the subscriber never started', async () => {
    await expect(
      stopMqttIntake({
        unwrap: () => {
          throw new Error('Not initialized');
        },
      }),
    ).resolves.toBeUndefined();
  });

  it('does not hang when the client never reports closed', async () => {
    const end = jest.fn();

    await stopMqttIntake({ unwrap: () => ({ end }) as never }, 20);

    expect(end).toHaveBeenCalledTimes(1);
  });
});
