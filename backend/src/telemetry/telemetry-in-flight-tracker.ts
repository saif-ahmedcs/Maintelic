import { Injectable } from '@nestjs/common';

/** How long a shutdown waits for already-acknowledged readings to be stored. */
export const TELEMETRY_DRAIN_TIMEOUT_MS = 10_000;

export interface DrainResult {
  drained: boolean;
  /** Handlers that were still running when the wait ended. */
  remaining: number;
}

/**
 * Remembers which MQTT telemetry handlers are still running.
 *
 * MQTT.js acknowledges (PUBACK) a QoS 1 message as soon as it is emitted,
 * before the async handler has stored it, so the broker will never redeliver
 * it. Until the handler has committed the reading to Postgres (or handed it to
 * the durable Redis queue) the reading exists only in this process. A graceful
 * shutdown must therefore wait for these handlers; otherwise every restart
 * that coincides with a backlog (for example the replay after a previous
 * restart) silently drops whatever was still in memory.
 */
@Injectable()
export class TelemetryInFlightTracker {
  private readonly pending = new Set<Promise<unknown>>();

  get size(): number {
    return this.pending.size;
  }

  /** Runs `work` and tracks it until it settles. Returns the work's own promise. */
  track<T>(work: () => Promise<T>): Promise<T> {
    const promise = work();
    this.pending.add(promise);
    const forget = () => {
      this.pending.delete(promise);
    };
    promise.then(forget, forget);
    return promise;
  }

  /**
   * Resolves once nothing is in flight, or after `timeoutMs`. Handlers that
   * start while waiting are waited for as well.
   */
  async drain(
    timeoutMs: number = TELEMETRY_DRAIN_TIMEOUT_MS,
  ): Promise<DrainResult> {
    const deadline = Date.now() + timeoutMs;

    while (this.pending.size > 0) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return { drained: false, remaining: this.pending.size };
      }

      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remainingMs);
      });
      try {
        await Promise.race([Promise.allSettled(this.pending), timeout]);
      } finally {
        clearTimeout(timer);
      }
    }

    return { drained: true, remaining: 0 };
  }
}
