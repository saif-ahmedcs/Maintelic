import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTelemetryAssetIdIngestedAtIndex1791300000000 implements MigrationInterface {
  name = 'AddTelemetryAssetIdIngestedAtIndex1791300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX "IDX_telemetry_readings_asset_id_ingested_at"
      ON "telemetry_readings" ("asset_id", "ingested_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_telemetry_readings_asset_id_ingested_at"`,
    );
  }
}
