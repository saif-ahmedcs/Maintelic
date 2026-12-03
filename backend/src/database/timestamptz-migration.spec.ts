import type { QueryRunner } from 'typeorm';
import { ConvertTimestampsToTimestamptz1791200000000 } from './migrations/1791200000000-ConvertTimestampsToTimestamptz';

const EXPECTED_COLUMNS = [
  'users.created_at',
  'refresh_tokens.created_at',
  'audit_logs.created_at',
  'assets.installed_at',
  'maintenance_plans.last_completed_at',
  'maintenance_plans.next_due_at',
  'work_orders.opened_at',
  'work_orders.assigned_at',
  'work_orders.started_at',
  'work_orders.completed_at',
  'work_orders.cancelled_at',
  'inventory_transactions.created_at',
  'asset_state_history.changed_at',
  'notifications.created_at',
  'notifications.resolved_at',
].sort();

async function run(direction: 'up' | 'down'): Promise<string[]> {
  const query = jest.fn().mockResolvedValue(undefined);
  const migration = new ConvertTimestampsToTimestamptz1791200000000();
  await migration[direction]({ query } as unknown as QueryRunner);
  return query.mock.calls.map(([sql]) => sql as string);
}

function convertedColumns(statements: string[]): string[] {
  return statements
    .flatMap((sql) => {
      const table = /^ALTER TABLE "(\w+)"/.exec(sql)![1];
      return [...sql.matchAll(/ALTER COLUMN "(\w+)"/g)].map(
        (match) => `${table}.${match[1]}`,
      );
    })
    .sort();
}

describe('ConvertTimestampsToTimestamptz migration', () => {
  it('up() converts exactly the 15 affected columns to timestamptz, reading values as UTC', async () => {
    const statements = await run('up');

    expect(convertedColumns(statements)).toEqual(EXPECTED_COLUMNS);
    for (const sql of statements) {
      const clauses = sql.split(', ALTER COLUMN');
      for (const clause of clauses) {
        expect(clause).toContain('TYPE TIMESTAMP WITH TIME ZONE');
        expect(clause).toMatch(/USING "(\w+)" AT TIME ZONE 'UTC'$/);
      }
    }
  });

  it('down() restores the same 15 columns as the inverse UTC conversion', async () => {
    const statements = await run('down');

    expect(convertedColumns(statements)).toEqual(EXPECTED_COLUMNS);
    for (const sql of statements) {
      expect(sql).toContain('TYPE TIMESTAMP WITHOUT TIME ZONE');
      expect(sql).toContain(`AT TIME ZONE 'UTC'`);
      expect(sql).not.toContain('WITH TIME ZONE USING');
    }
  });

  it('issues one ALTER TABLE per table so each table is rewritten once', async () => {
    const statements = await run('up');
    const tables = statements.map(
      (sql) => /^ALTER TABLE "(\w+)"/.exec(sql)![1],
    );

    expect(new Set(tables).size).toBe(tables.length);
  });
});
