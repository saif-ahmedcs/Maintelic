import { MigrationInterface, QueryRunner } from 'typeorm';

const COLUMNS_BY_TABLE: ReadonlyArray<[table: string, columns: string[]]> = [
  ['users', ['created_at']],
  ['refresh_tokens', ['created_at']],
  ['audit_logs', ['created_at']],
  ['assets', ['installed_at']],
  ['maintenance_plans', ['last_completed_at', 'next_due_at']],
  [
    'work_orders',
    ['opened_at', 'assigned_at', 'started_at', 'completed_at', 'cancelled_at'],
  ],
  ['inventory_transactions', ['created_at']],
  ['asset_state_history', ['changed_at']],
  ['notifications', ['created_at', 'resolved_at']],
];

function alterColumnTypes(
  table: string,
  columns: string[],
  targetType: string,
): string {
  const clauses = columns.map(
    (column) =>
      `ALTER COLUMN "${column}" TYPE ${targetType} USING "${column}" AT TIME ZONE 'UTC'`,
  );
  return `ALTER TABLE "${table}" ${clauses.join(', ')}`;
}

export class ConvertTimestampsToTimestamptz1791200000000 implements MigrationInterface {
  name = 'ConvertTimestampsToTimestamptz1791200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, columns] of COLUMNS_BY_TABLE) {
      await queryRunner.query(
        alterColumnTypes(table, columns, 'TIMESTAMP WITH TIME ZONE'),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table, columns] of COLUMNS_BY_TABLE) {
      await queryRunner.query(
        alterColumnTypes(table, columns, 'TIMESTAMP WITHOUT TIME ZONE'),
      );
    }
  }
}
