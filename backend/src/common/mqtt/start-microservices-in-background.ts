import { Logger } from '@nestjs/common';

interface MicroserviceHost {
  startAllMicroservices(): Promise<unknown>;
}

const logger = new Logger('MqttBootstrap');

export function startMicroservicesInBackground(
  app: MicroserviceHost,
): Promise<void> {
  logger.log(
    'Starting the MQTT subscriber in the background; the HTTP API does not wait for the broker.',
  );
  return app.startAllMicroservices().then(
    () => {
      logger.log('MQTT subscriber connected to the broker and subscribed.');
    },
    (error: unknown) => {
      logger.error(
        'MQTT subscriber failed to start; telemetry will not be ingested until the backend is restarted.',
        error instanceof Error ? error.stack : String(error),
      );
    },
  );
}
