import { Controller, Logger } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { RequestContext } from '../common/context/request-context';
import {
  RECORDED_AT_FUTURE_TOLERANCE_MS,
  RECORDED_AT_PAST_TOLERANCE_MS,
  TelemetryReadingDto,
} from './dto/telemetry-reading.dto';
import { TelemetryInFlightTracker } from './telemetry-in-flight-tracker';
import { TelemetryService } from './telemetry.service';

@Controller()
export class TelemetryController {
  private readonly logger = new Logger(TelemetryController.name);

  constructor(
    private readonly telemetryService: TelemetryService,
    private readonly inFlight: TelemetryInFlightTracker,
  ) {}

  @EventPattern('factory/+/asset/+/telemetry')
  async handleTelemetry(@Payload() payload: unknown): Promise<void> {
    // MQTT.js has already acknowledged this message (PUBACK) by the time we
    // run, so a graceful shutdown must wait for it: track it until it settles.
    return this.inFlight.track(() => this.process(payload));
  }

  private async process(payload: unknown): Promise<void> {
    const correlationId = randomUUID();

    return RequestContext.run({ requestId: correlationId }, async () => {
      if (
        typeof payload !== 'object' ||
        payload === null ||
        Array.isArray(payload)
      ) {
        this.logger.warn(
          `Rejected non-object telemetry payload: ${JSON.stringify(payload)}`,
        );
        return;
      }

      const reading = plainToInstance(TelemetryReadingDto, payload);
      const errors = await validate(reading, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      if (errors.length > 0) {
        this.logger.warn(
          `Rejected malformed telemetry payload: ${JSON.stringify(payload)} — ${errors
            .map((e) => Object.values(e.constraints ?? {}).join(', '))
            .join('; ')}`,
        );
        return;
      }

      const skewMs = Date.parse(reading.recordedAt) - Date.now();
      if (
        skewMs > RECORDED_AT_FUTURE_TOLERANCE_MS ||
        -skewMs > RECORDED_AT_PAST_TOLERANCE_MS
      ) {
        const direction = skewMs > 0 ? 'ahead of' : 'behind';
        const toleranceMs =
          skewMs > 0
            ? RECORDED_AT_FUTURE_TOLERANCE_MS
            : RECORDED_AT_PAST_TOLERANCE_MS;
        this.logger.warn(
          `Rejected telemetry reading for asset ${reading.assetId}: recordedAt ` +
            `${reading.recordedAt} is ${Math.abs(skewMs)}ms ${direction} the server clock, ` +
            `outside the ${toleranceMs}ms tolerance — a publisher-controlled ` +
            `timestamp this far off cannot be trusted`,
        );
        return;
      }

      this.logger.log(
        `Ingesting telemetry reading for asset ${reading.assetId}`,
      );
      await this.telemetryService.ingest(reading, correlationId);
    });
  }
}
