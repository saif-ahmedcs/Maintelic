import { Logger } from '@nestjs/common';

export interface GracefulShutdownSteps {
  stopIntake: () => Promise<void>;
  drainInFlight: () => Promise<void>;
  closeApp: () => Promise<void>;
}

export interface GracefulShutdownOptions {
  /** Hard stop if the steps have not finished by then. */
  forceExitAfterMs?: number;
  exit?: (code: number) => void;
}

export const DEFAULT_FORCE_EXIT_AFTER_MS = 30_000;

const logger = new Logger('Shutdown');

export function createGracefulShutdown(
  steps: GracefulShutdownSteps,
  options: GracefulShutdownOptions = {},
): (signal: string) => Promise<void> {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const forceExitAfterMs =
    options.forceExitAfterMs ?? DEFAULT_FORCE_EXIT_AFTER_MS;
  let started = false;

  return async function shutdown(signal: string): Promise<void> {
    if (started) {
      logger.warn(`Received ${signal} again during shutdown; exiting now.`);
      exit(1);
      return;
    }
    started = true;
    logger.log(`Received ${signal}; shutting down gracefully.`);

    const watchdog = setTimeout(() => {
      logger.error(
        `Graceful shutdown did not finish within ${forceExitAfterMs}ms; forcing exit.`,
      );
      exit(1);
    }, forceExitAfterMs);
    watchdog.unref();

    let failed = false;
    const ordered: Array<[string, () => Promise<void>]> = [
      ['stop intake', steps.stopIntake],
      ['drain in-flight readings', steps.drainInFlight],
      ['close application', steps.closeApp],
    ];
    for (const [name, step] of ordered) {
      try {
        await step();
      } catch (error) {
        failed = true;
        logger.error(
          `Shutdown step "${name}" failed`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    clearTimeout(watchdog);
    logger.log('Shutdown complete.');
    exit(failed ? 1 : 0);
  };
}

export function registerGracefulShutdown(
  shutdown: (signal: string) => Promise<void>,
  signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'],
  target: Pick<NodeJS.Process, 'on'> = process,
): void {
  for (const signal of signals) {
    target.on(signal, () => {
      void shutdown(signal);
    });
  }
}
