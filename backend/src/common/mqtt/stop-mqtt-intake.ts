interface MqttClientLike {
  end(force: boolean, opts: object, callback: () => void): unknown;
}

interface MicroserviceLike {
  unwrap<T>(): T;
}

export async function stopMqttIntake(
  microservice: MicroserviceLike,
  timeoutMs = 5000,
): Promise<void> {
  let client: MqttClientLike;
  try {
    client = microservice.unwrap<MqttClientLike>();
  } catch {
    return;
  }

  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    client.end(false, {}, () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
}
