import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MQTT QoS 1 is at-least-once, so a redelivered PUBLISH used to be stored as a
 * second row (the row id is generated per delivery) and counted twice by the
 * 3-consecutive-readings rule. A reading is now identified by
 * (asset_id, recorded_at); the insert path already treats a unique violation
 * as "already persisted".
 *
 * Existing duplicates would make the unique index fail to build, so they are
 * collapsed first, keeping the earliest-ingested row of each group (ties
 * broken by id).
 *
 * The unique index covers the same columns as the plain index created in
 * CreateTelemetryReadings, so that one is redundant and is replaced.
 */
export class AddTelemetryUniqueAssetRecordedAt1791400000000 implements MigrationInterface {
  name = 'AddTelemetryUniqueAssetRecordedAt1791400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "telemetry_readings" AS duplicate
      USING "telemetry_readings" AS kept
      WHERE duplicate."asset_id" = kept."asset_id"
        AND duplicate."recorded_at" = kept."recorded_at"
        AND (duplicate."ingested_at", duplicate."id")
          > (kept."ingested_at", kept."id")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_telemetry_readings_asset_id_recorded_at"
      ON "telemetry_readings" ("asset_id", "recorded_at")
    `);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_0165e1ab2be81627fb990682ca"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Rows collapsed by up() cannot be restored.
    await queryRunner.query(`
      CREATE INDEX "IDX_0165e1ab2be81627fb990682ca"
      ON "telemetry_readings" ("asset_id", "recorded_at")
    `);
    await queryRunner.query(
      `DROP INDEX "public"."UQ_telemetry_readings_asset_id_recorded_at"`,
    );
  }
}
