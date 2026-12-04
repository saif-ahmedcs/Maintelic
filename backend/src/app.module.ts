import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { envValidationSchema } from './config/env.validation';
import { APP_FILTER } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { HealthModule } from './health/health.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { AuditModule } from './audit/audit.module';
import { PlantsModule } from './plants/plants.module';
import { LocationsModule } from './locations/locations.module';
import { AssetTypesModule } from './asset-types/asset-types.module';
import { AssetsModule } from './assets/assets.module';
import { MaintenancePlansModule } from './maintenance-plans/maintenance-plans.module';
import { InventoryModule } from './inventory/inventory.module';
import { WorkOrdersModule } from './work-orders/work-orders.module';
import { TelemetryModule } from './telemetry/telemetry.module';
import { BullModule } from '@nestjs/bullmq';
import { ConditionMonitoringModule } from './condition-monitoring/condition-monitoring.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ClientErrorsModule } from './client-errors/client-errors.module';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { PasswordChangeRequiredGuard } from './auth/guards/password-change-required.guard';
import { UserThrottlerGuard } from './common/throttler/user-throttler.guard';
import { defaultThrottleLimit } from './common/throttler/default-throttle';
import { DEFAULT_JOB_RETENTION_OPTIONS } from './common/queue/job-retention';
import { PG_UTC_SESSION_EXTRA } from './database/pg-session-options';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath:
        process.env.NODE_ENV === 'test'
          ? ['../.env.test', '../.env']
          : '../.env',
      validationSchema: envValidationSchema,
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('POSTGRES_HOST'),
        port: config.get<number>('POSTGRES_PORT'),
        username: config.get<string>('POSTGRES_USER'),
        password: config.get<string>('POSTGRES_PASSWORD'),
        database: config.get<string>('POSTGRES_DB'),
        synchronize: false,
        autoLoadEntities: true,
        extra: PG_UTC_SESSION_EXTRA,
      }),
    }),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST'),
          port: config.get<number>('REDIS_PORT'),
        },
        defaultJobOptions: DEFAULT_JOB_RETENTION_OPTIONS,
      }),
    }),
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: defaultThrottleLimit,
      },
    ]),
    ScheduleModule.forRoot(),
    HealthModule,
    UsersModule,
    AuthModule,
    AuditModule,
    PlantsModule,
    LocationsModule,
    AssetTypesModule,
    AssetsModule,
    MaintenancePlansModule,
    InventoryModule,
    WorkOrdersModule,
    TelemetryModule,
    NotificationsModule,
    ConditionMonitoringModule,
    ClientErrorsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PasswordChangeRequiredGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
