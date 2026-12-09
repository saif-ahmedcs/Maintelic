interface MqttClientLike {
  end(force: boolean, opts: object, callback: () => void): unknown;
}

interface MicroserviceLike {
  unwrap<T>(): T;
}

/**
 * Disconnects the backend's MQTT client so no further message is delivered
 * (and acknowledged) while the process is shutting down. The disconnect is
 * graceful, so PUBACKs already queued are flushed first, and the persistent
 * session stays on the broker: messages published from now on queue there
 * until the backend reconnects.
 *
 * Resolves after the client has closed (or `timeoutMs`), plus one event-loop
 * turn so handlers for messages emitted just before the close have started
 * and are visible to the in-flight tracker.
 */
export async function stopMqttIntake(
  microservice: MicroserviceLike,
  timeoutMs = 5000,
): Promise<void> {
  let client: MqttClientLike;
  try {
    client = microservice.unwrap<MqttClientLike>();
  } catch {
    return; // The subscriber never started, so nothing is arriving.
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
