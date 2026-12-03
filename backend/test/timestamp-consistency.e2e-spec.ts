import { randomUUID } from 'node:crypto';
import { config } from 'dotenv';
import { DataSource, Repository } from 'typeorm';
import { AiInsightsService } from './../src/ai-insights/ai-insights.service';
import { AssetStateHistory } from './../src/asset-history/entities/asset-state-history.entity';
import { AssetType } from './../src/asset-types/entities/asset-type.entity';
import { Asset } from './../src/assets/entities/asset.entity';
import { AuditQueryDto } from './../src/audit/dto/audit-query.dto';
import { AuditLog } from './../src/audit/entities/audit-log.entity';
import { AuditService } from './../src/audit/audit.service';
import { RefreshToken } from './../src/auth/entities/refresh-token.entity';
import { ScheduledChecksService } from './../src/condition-monitoring/scheduled-checks.service';
import { PG_UTC_SESSION_EXTRA } from './../src/database/pg-session-options';
import { InventoryService } from './../src/inventory/inventory.service';
import { InventoryTransaction } from './../src/inventory/entities/inventory-transaction.entity';
import { SparePart } from './../src/inventory/entities/spare-part.entity';
import { Location } from './../src/locations/entities/location.entity';
import { MaintenancePlan } from './../src/maintenance-plans/entities/maintenance-plan.entity';
import { MaintenanceTask } from './../src/maintenance-plans/entities/maintenance-task.entity';
import { MaintenancePlansService } from './../src/maintenance-plans/maintenance-plans.service';
import { Notification } from './../src/notifications/entities/notification.entity';
import { NotificationsService } from './../src/notifications/notifications.service';
import { Plant } from './../src/plants/entities/plant.entity';
import { TelemetryReading } from './../src/telemetry/entities/telemetry-reading.entity';
import { Role } from './../src/users/entities/role.entity';
import { User } from './../src/users/entities/user.entity';
import { WorkOrderPart } from './../src/work-orders/entities/work-order-part.entity';
import {
  WorkOrder,
  WorkOrderPriority,
  WorkOrderSource,
  WorkOrderStatus,
} from './../src/work-orders/entities/work-order.entity';
import {
  runSpecInTimezone,
  TZ_UNDER_TEST_ENV,
} from './utils/run-spec-in-timezone';

const HOST_ZONES = ['Asia/Kolkata', 'America/New_York'];
const SPEC_FILE = 'test/timestamp-consistency.e2e-spec.ts';

const CONVERTED_COLUMNS: ReadonlyArray<[table: string, column: string]> = [
  ['users', 'created_at'],
  ['refresh_tokens', 'created_at'],
  ['audit_logs', 'created_at'],
  ['assets', 'installed_at'],
  ['maintenance_plans', 'last_completed_at'],
  ['maintenance_plans', 'next_due_at'],
  ['work_orders', 'opened_at'],
  ['work_orders', 'assigned_at'],
  ['work_orders', 'started_at'],
  ['work_orders', 'completed_at'],
  ['work_orders', 'cancelled_at'],
  ['inventory_transactions', 'created_at'],
  ['asset_state_history', 'changed_at'],
  ['notifications', 'created_at'],
  ['notifications', 'resolved_at'],
];

const COLUMNS_WITH_NOW_DEFAULT: ReadonlyArray<[string, string]> = [
  ['users', 'created_at'],
  ['refresh_tokens', 'created_at'],
  ['audit_logs', 'created_at'],
  ['work_orders', 'opened_at'],
  ['inventory_transactions', 'created_at'],
  ['asset_state_history', 'changed_at'],
  ['notifications', 'created_at'],
];

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const CLOCK_TOLERANCE_MS = 10_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function toOffsetIso(instant: Date, offsetMinutes: number): string {
  const shifted = new Date(instant.getTime() + offsetMinutes * MINUTE_MS);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return shifted.toISOString().replace('Z', `${sign}${hh}:${mm}`);
}

const zoneUnderTest = process.env[TZ_UNDER_TEST_ENV];

if (!zoneUnderTest) {
  describe.each(HOST_ZONES)(
    'timestamp consistency (e2e) — child process with TZ=%s',
    (zone) => {
      it(`passes when the Node host runs in ${zone}`, () => {
        runSpecInTimezone(zone, SPEC_FILE, 'test/jest-e2e.json');
      }, 180_000);
    },
  );
} else {
  describe(`timestamp consistency (e2e) — host TZ ${zoneUnderTest}`, () => {
    let dataSource: DataSource;
    let plansService: MaintenancePlansService;
    let auditService: AuditService;
    let checks: ScheduledChecksService;
    let workOrderRepo: Repository<WorkOrder>;
    const ownedPlanIds = new Set<string>();

    async function createAsset(): Promise<string> {
      const tag = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
      const [{ id: plantId }] = await dataSource.query(
        `INSERT INTO plants (name) VALUES ($1) RETURNING id`,
        [`TZ plant ${tag}`],
      );
      const [{ id: locationId }] = await dataSource.query(
        `INSERT INTO locations (plant_id, name) VALUES ($1, $2) RETURNING id`,
        [plantId, `TZ location ${tag}`],
      );
      const [{ id: assetTypeId }] = await dataSource.query(
        `INSERT INTO asset_types (name) VALUES ($1) RETURNING id`,
        [`TZ type ${tag}`],
      );
      const [{ id }] = await dataSource.query(
        `INSERT INTO assets (asset_type_id, location_id, tag) VALUES ($1, $2, $3) RETURNING id`,
        [assetTypeId, locationId, `TZ-${tag}`],
      );
      return id;
    }

    async function createPlan(
      assetId: string,
      nextDueAt: Date,
    ): Promise<MaintenancePlan> {
      const planRepo = dataSource.getRepository(MaintenancePlan);
      const plan = await planRepo.save(
        planRepo.create({
          assetId,
          name: `TZ plan ${randomUUID()}`,
          intervalDays: 7,
          nextDueAt,
          lastCompletedAt: null,
          active: true,
        }),
      );
      ownedPlanIds.add(plan.id);
      return plan;
    }

    beforeAll(async () => {
      for (const file of ['../.env.test', '../.env']) {
        config({ path: file });
      }

      dataSource = new DataSource({
        type: 'postgres',
        host: process.env.POSTGRES_HOST,
        port: parseInt(process.env.POSTGRES_PORT ?? '5432', 10),
        username: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        database: process.env.POSTGRES_DB,
        synchronize: false,
        entities: [
          AssetStateHistory,
          AssetType,
          Asset,
          AuditLog,
          RefreshToken,
          InventoryTransaction,
          SparePart,
          Location,
          MaintenancePlan,
          MaintenanceTask,
          Notification,
          Plant,
          TelemetryReading,
          Role,
          User,
          WorkOrderPart,
          WorkOrder,
        ],
        extra: PG_UTC_SESSION_EXTRA,
      });
      await dataSource.initialize();

      workOrderRepo = dataSource.getRepository(WorkOrder);
      auditService = new AuditService(dataSource.getRepository(AuditLog));
      const notificationsService = new NotificationsService(
        dataSource.getRepository(Notification),
        dataSource,
        auditService,
      );
      plansService = new MaintenancePlansService(
        dataSource.getRepository(MaintenancePlan),
        dataSource.getRepository(MaintenanceTask),
        dataSource,
        auditService,
        notificationsService,
      );

      const realFindAllDue = plansService.findAllDue.bind(plansService);
      jest
        .spyOn(plansService, 'findAllDue')
        .mockImplementation(async () =>
          (await realFindAllDue()).filter((plan) => ownedPlanIds.has(plan.id)),
        );

      checks = new ScheduledChecksService(
        plansService,
        {
          findAllLowStock: jest.fn().mockResolvedValue([]),
        } as unknown as InventoryService,
        notificationsService,
        dataSource,
        workOrderRepo,
        {
          generate: jest.fn().mockResolvedValue(null),
        } as unknown as AiInsightsService,
        auditService,
      );
    });

    afterAll(async () => {
      if (!dataSource?.isInitialized) {
        return;
      }
      if (ownedPlanIds.size > 0) {
        await dataSource.query(
          `UPDATE maintenance_plans SET active = false WHERE id = ANY($1)`,
          [[...ownedPlanIds]],
        );
      }
      await dataSource.destroy();
    });

    it('runs with a real non-UTC host time zone', () => {
      expect(process.env.TZ).toBe(zoneUnderTest);
      const winter = new Date('2026-01-15T12:00:00Z').getTimezoneOffset();
      expect(winter).not.toBe(0);
    });

    it('pins every pooled connection to a UTC session time zone', async () => {
      const rows = await dataSource.query(`SHOW timezone`);
      expect(rows[0].TimeZone).toBe('UTC');
    });

    describe('schema', () => {
      it('has no timestamp without time zone column left in public', async () => {
        const rows: Array<{ table_name: string; column_name: string }> =
          await dataSource.query(
            `SELECT table_name, column_name
               FROM information_schema.columns
              WHERE table_schema = 'public'
                AND data_type = 'timestamp without time zone'`,
          );
        expect(rows).toEqual([]);
      });

      it.each(CONVERTED_COLUMNS)(
        '%s.%s is timestamptz',
        async (table, column) => {
          const rows = await dataSource.query(
            `SELECT data_type FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
            [table, column],
          );
          expect(rows).toEqual([{ data_type: 'timestamp with time zone' }]);
        },
      );

      it.each(COLUMNS_WITH_NOW_DEFAULT)(
        '%s.%s keeps DEFAULT now()',
        async (table, column) => {
          const rows = await dataSource.query(
            `SELECT column_default, is_nullable FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
            [table, column],
          );
          expect(rows).toEqual([
            { column_default: 'now()', is_nullable: 'NO' },
          ]);
        },
      );
    });

    describe('work order timeline', () => {
      it('keeps DB-generated opened_at and app-written step times on one UTC timeline', async () => {
        const assetId = await createAsset();
        const saved = await workOrderRepo.save(
          workOrderRepo.create({
            assetId,
            status: WorkOrderStatus.OPEN,
            source: WorkOrderSource.MANUAL,
            priority: WorkOrderPriority.MEDIUM,
            description: 'timeline',
          }),
        );

        await sleep(25);
        await workOrderRepo.update(saved.id, { assignedAt: new Date() });
        await sleep(25);
        await workOrderRepo.update(saved.id, { startedAt: new Date() });
        await sleep(25);
        await workOrderRepo.update(saved.id, { completedAt: new Date() });

        const wo = await workOrderRepo.findOneByOrFail({ id: saved.id });
        const now = Date.now();

        for (const value of [
          wo.openedAt,
          wo.assignedAt,
          wo.startedAt,
          wo.completedAt,
        ]) {
          expect(Math.abs((value as Date).getTime() - now)).toBeLessThan(
            CLOCK_TOLERANCE_MS,
          );
        }

        expect(wo.assignedAt!.getTime()).toBeGreaterThanOrEqual(
          wo.openedAt.getTime() - 2000,
        );
        expect(wo.startedAt!.getTime()).toBeGreaterThan(
          wo.assignedAt!.getTime(),
        );
        expect(wo.completedAt!.getTime()).toBeGreaterThan(
          wo.startedAt!.getTime(),
        );

        const [diff] = await dataSource.query(
          `SELECT abs(extract(epoch FROM now()) - extract(epoch FROM opened_at))    AS opened,
                  abs(extract(epoch FROM now()) - extract(epoch FROM assigned_at))  AS assigned,
                  abs(extract(epoch FROM now()) - extract(epoch FROM started_at))   AS started,
                  abs(extract(epoch FROM now()) - extract(epoch FROM completed_at)) AS completed
             FROM work_orders WHERE id = $1`,
          [saved.id],
        );
        for (const seconds of Object.values(diff)) {
          expect(Number(seconds)).toBeLessThan(CLOCK_TOLERANCE_MS / 1000);
        }
      });

      it('serialises timestamps as the same UTC ISO instants the database holds', async () => {
        const assetId = await createAsset();
        const saved = await workOrderRepo.save(
          workOrderRepo.create({
            assetId,
            status: WorkOrderStatus.OPEN,
            source: WorkOrderSource.MANUAL,
            priority: WorkOrderPriority.LOW,
            description: 'api shape',
          }),
        );
        const [row] = await dataSource.query(
          `SELECT to_char(opened_at AT TIME ZONE 'UTC',
                          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS iso
             FROM work_orders WHERE id = $1`,
          [saved.id],
        );
        const reloaded = await workOrderRepo.findOneByOrFail({ id: saved.id });
        expect(JSON.parse(JSON.stringify(reloaded)).openedAt).toBe(row.iso);
      });
    });

    describe('maintenance plan due-date comparisons', () => {
      it('reports a plan due when next_due_at has passed and not before', async () => {
        const assetId = await createAsset();
        const duePlan = await createPlan(
          assetId,
          new Date(Date.now() - MINUTE_MS),
        );
        const futurePlan = await createPlan(
          assetId,
          new Date(Date.now() + MINUTE_MS),
        );

        const dueIds = (await plansService.findAllDue()).map((p) => p.id);

        expect(dueIds).toContain(duePlan.id);
        expect(dueIds).not.toContain(futurePlan.id);
      });

      it('stores next_due_at exactly as the instant the application supplied', async () => {
        const assetId = await createAsset();
        const supplied = new Date(Date.now() + 3 * 24 * HOUR_MS);
        const plan = await createPlan(assetId, supplied);

        const [row] = await dataSource.query(
          `SELECT (extract(epoch FROM next_due_at) * 1000)::bigint AS ms
             FROM maintenance_plans WHERE id = $1`,
          [plan.id],
        );
        expect(Number(row.ms)).toBe(supplied.getTime());
      });
    });

    describe('scheduled work order cycle guard', () => {
      it('does not raise a second work order for the same due cycle', async () => {
        const assetId = await createAsset();
        const plan = await createPlan(
          assetId,
          new Date(Date.now() - 2 * HOUR_MS),
        );

        await checks.checkOverdueMaintenance();
        let orders = await workOrderRepo.find({
          where: { maintenancePlanId: plan.id },
        });
        expect(orders).toHaveLength(1);
        expect(orders[0].source).toBe(WorkOrderSource.PLANNED);
        expect(
          Math.abs(orders[0].openedAt.getTime() - Date.now()),
        ).toBeLessThan(CLOCK_TOLERANCE_MS);

        await workOrderRepo.update(orders[0].id, {
          status: WorkOrderStatus.CANCELLED,
          cancelledAt: new Date(),
        });
        await checks.checkOverdueMaintenance();

        orders = await workOrderRepo.find({
          where: { maintenancePlanId: plan.id },
        });
        expect(orders).toHaveLength(1);
      });

      it('still raises a work order for a new cycle after an earlier one', async () => {
        const assetId = await createAsset();
        const plan = await createPlan(
          assetId,
          new Date(Date.now() - 30 * MINUTE_MS),
        );

        await dataSource.query(
          `INSERT INTO work_orders
             (asset_id, maintenance_plan_id, status, source, priority,
              description, opened_at, completed_at)
           VALUES ($1, $2, 'COMPLETED', 'PLANNED', 'MEDIUM', 'previous cycle',
                   now() - interval '1 hour', now() - interval '45 minutes')`,
          [assetId, plan.id],
        );

        await checks.checkOverdueMaintenance();

        const orders = await workOrderRepo.find({
          where: { maintenancePlanId: plan.id },
        });
        expect(orders).toHaveLength(2);
      });
    });

    describe('audit log date filters', () => {
      it('applies ISO 8601 bounds with an explicit offset at the right instant, and treats offset-less bounds as UTC', async () => {
        const entityId = randomUUID();
        await dataSource.transaction((manager) =>
          auditService.record(manager, {
            actorUserId: null,
            entityType: 'TimestampConsistency',
            entityId,
            action: 'CHECK',
            source: 'test',
          }),
        );

        const query = (extra: Partial<AuditQueryDto>) =>
          Object.assign(new AuditQueryDto(), { entityId }, extra);
        const [entry] = (await auditService.findAll(query({}))).data;
        const created = entry.createdAt;
        expect(Math.abs(created.getTime() - Date.now())).toBeLessThan(
          CLOCK_TOLERANCE_MS,
        );

        const second = 1000;
        const count = async (extra: Partial<AuditQueryDto>) =>
          (await auditService.findAll(query(extra))).data.length;

        expect(
          await count({
            dateFrom: toOffsetIso(new Date(created.getTime() - second), 330),
            dateTo: toOffsetIso(new Date(created.getTime() + second), -240),
          }),
        ).toBe(1);
        expect(
          await count({
            dateFrom: toOffsetIso(new Date(created.getTime() + second), 330),
          }),
        ).toBe(0);
        expect(
          await count({
            dateTo: toOffsetIso(new Date(created.getTime() - second), -240),
          }),
        ).toBe(0);

        const offsetLess = (instant: Date) =>
          instant.toISOString().replace('Z', '');
        expect(
          await count({
            dateFrom: offsetLess(new Date(created.getTime() - second)),
            dateTo: offsetLess(new Date(created.getTime() + second)),
          }),
        ).toBe(1);
        expect(
          await count({
            dateFrom: offsetLess(new Date(created.getTime() + second)),
          }),
        ).toBe(0);
      });
    });
  });
}
