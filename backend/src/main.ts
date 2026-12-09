import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { CorrelatedLogger } from './common/logger/correlated-logger';
import { buildBackendMqttOptions } from './common/mqtt/mqtt-connection-options';
import { startMicroservicesInBackground } from './common/mqtt/start-microservices-in-background';
import { stopMqttIntake } from './common/mqtt/stop-mqtt-intake';
import {
  createGracefulShutdown,
  registerGracefulShutdown,
} from './common/shutdown/graceful-shutdown';
import { buildSwaggerDocument } from './common/swagger/swagger-document';
import {
  TELEMETRY_DRAIN_TIMEOUT_MS,
  TelemetryInFlightTracker,
} from './telemetry/telemetry-in-flight-tracker';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

const JSON_BODY_LIMIT = '100kb';
const logger = new Logger('Bootstrap');

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.useLogger(new CorrelatedLogger());
  app.use(helmet());
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.useBodyParser('urlencoded', { extended: true, limit: JSON_BODY_LIMIT });
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerDocument = buildSwaggerDocument(app);
  SwaggerModule.setup('api/docs', app, swaggerDocument);

  const mqttMicroservice = app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.MQTT,
    options: buildBackendMqttOptions({
      host: process.env.MQTT_HOST as string,
      port: process.env.MQTT_PORT as string,
      password: process.env.MQTT_BACKEND_PASSWORD as string,
      clientId: process.env.MQTT_BACKEND_CLIENT_ID,
    }),
  });

  await app.listen(process.env.PORT ?? 3000);
  void startMicroservicesInBackground(app);

  const inFlight = app.get(TelemetryInFlightTracker);
  registerGracefulShutdown(
    createGracefulShutdown({
      stopIntake: () => stopMqttIntake(mqttMicroservice),
      drainInFlight: async () => {
        const { drained, remaining } = await inFlight.drain(
          TELEMETRY_DRAIN_TIMEOUT_MS,
        );
        if (!drained) {
          logger.error(
            `${remaining} acknowledged telemetry reading(s) were still being stored after ${TELEMETRY_DRAIN_TIMEOUT_MS}ms and may be lost.`,
          );
        }
      },
      closeApp: () => app.close(),
    }),
  );
}
bootstrap();
