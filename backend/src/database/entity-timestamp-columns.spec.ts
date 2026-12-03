import { readdirSync } from 'node:fs';
import * as path from 'node:path';
import { getMetadataArgsStorage } from 'typeorm';

const NON_TZ_TYPES = new Set<unknown>([
  'timestamp',
  'timestamp without time zone',
  'datetime',
  Date,
]);
const DATE_MODES = new Set(['createDate', 'updateDate', 'deleteDate']);

function entityFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entityFiles(full);
    }
    return entry.name.endsWith('.entity.ts') ? [full] : [];
  });
}

describe('entity timestamp column types', () => {
  const files = entityFiles(path.resolve(__dirname, '..'));

  beforeAll(() => {
    for (const file of files) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require(file);
    }
  });

  it('finds the entity files', () => {
    expect(files.length).toBeGreaterThanOrEqual(17);
  });

  it('declares every date column as timestamptz', () => {
    const offenders: string[] = [];
    let timestamptzColumns = 0;

    for (const column of getMetadataArgsStorage().columns) {
      const type: unknown = column.options.type;
      const designType: unknown =
        typeof column.target === 'function'
          ? Reflect.getMetadata(
              'design:type',
              (column.target as { prototype: object }).prototype,
              column.propertyName,
            )
          : undefined;
      const isDateColumn =
        DATE_MODES.has(column.mode) ||
        NON_TZ_TYPES.has(type) ||
        type === 'timestamptz' ||
        (type === undefined && designType === Date);

      if (!isDateColumn) {
        continue;
      }
      if (type === 'timestamptz') {
        timestamptzColumns += 1;
      } else {
        const owner =
          typeof column.target === 'function' ? column.target.name : 'unknown';
        offenders.push(`${owner}.${column.propertyName}`);
      }
    }

    expect(offenders).toEqual([]);
    // 15 converted by P2-1 + refresh_tokens.expires_at/revoked_at + telemetry x2.
    expect(timestamptzColumns).toBeGreaterThanOrEqual(19);
  });
});
