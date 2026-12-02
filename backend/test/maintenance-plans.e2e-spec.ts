import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { MaintenanceTask } from './../src/maintenance-plans/entities/maintenance-task.entity';
import { RoleName } from './../src/users/entities/role.entity';
import { registerAndLogin } from './utils/register-and-login';

describe('MaintenancePlans (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let adminToken: string;
  let technicianToken: string;
  let supervisorToken: string;
  let viewerToken: string;
  let assetId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    dataSource = moduleFixture.get(DataSource);
    await app.init();

    adminToken = (
      await registerAndLogin(app, dataSource, {
        role: RoleName.ADMIN,
        emailPrefix: 'mp-e2e-admin',
      })
    ).accessToken;
    technicianToken = (
      await registerAndLogin(app, dataSource, {
        role: RoleName.TECHNICIAN,
        emailPrefix: 'mp-e2e-tech',
      })
    ).accessToken;

    supervisorToken = (
      await registerAndLogin(app, dataSource, {
        role: RoleName.SUPERVISOR,
        emailPrefix: 'mp-e2e-sup',
      })
    ).accessToken;
    viewerToken = (
      await registerAndLogin(app, dataSource, {
        role: RoleName.VIEWER,
        emailPrefix: 'mp-e2e-viewer',
      })
    ).accessToken;

    const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

    const plantId = (
      await request(app.getHttpServer())
        .post('/plants')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `MP-e2e Plant ${tag}` })
        .expect(201)
    ).body.id;

    const locationId = (
      await request(app.getHttpServer())
        .post('/locations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ plantId, name: `MP-e2e Location ${tag}` })
        .expect(201)
    ).body.id;

    const assetTypeId = (
      await request(app.getHttpServer())
        .post('/asset-types')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `MP-e2e Pump ${tag}` })
        .expect(201)
    ).body.id;

    assetId = (
      await request(app.getHttpServer())
        .post('/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ assetTypeId, locationId, tag: `MP-e2e-${tag}` })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects unauthenticated requests and blocks TECHNICIAN writes', async () => {
    await request(app.getHttpServer()).get('/maintenance-plans').expect(401);

    await request(app.getHttpServer())
      .post('/maintenance-plans')
      .set('Authorization', `Bearer ${technicianToken}`)
      .send({ assetId, name: 'Should be blocked', intervalDays: 30 })
      .expect(403);
  });

  it('walks the full CRUD lifecycle, preserving untouched fields on partial update', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/maintenance-plans')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assetId, name: 'Quarterly Lubrication', intervalDays: 90 })
      .expect(201);

    const id = createRes.body.id;
    expect(createRes.body.assetId).toBe(assetId);
    expect(createRes.body.intervalDays).toBe(90);
    expect(createRes.body.active).toBe(true);
    // No explicit nextDueAt was sent, so the service must derive one instead
    // of leaving it null.
    expect(createRes.body.nextDueAt).not.toBeNull();

    // Regression check: an intervalDays-only PATCH must not clear `name`.
    const patchRes = await request(app.getHttpServer())
      .patch(`/maintenance-plans/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ intervalDays: 120 })
      .expect(200);
    expect(patchRes.body.intervalDays).toBe(120);
    expect(patchRes.body.name).toBe('Quarterly Lubrication');

    await request(app.getHttpServer())
      .delete(`/maintenance-plans/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/maintenance-plans/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);
  });

  it('rejects a plan for a nonexistent asset', async () => {
    await request(app.getHttpServer())
      .post('/maintenance-plans')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        assetId: '00000000-0000-0000-0000-000000000000',
        name: 'Orphan plan',
        intervalDays: 30,
      })
      .expect(404);
  });

  it('paginates correctly: page 2 returns different records than page 1', async () => {
    const tag = `pg-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    for (let i = 0; i < 6; i++) {
      await request(app.getHttpServer())
        .post('/maintenance-plans')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ assetId, name: `${tag}-${i}`, intervalDays: 30 })
        .expect(201);
    }

    const page1 = await request(app.getHttpServer())
      .get('/maintenance-plans')
      .query({ page: 1, limit: 3, sortBy: 'plan.name', sortDir: 'ASC' })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const page2 = await request(app.getHttpServer())
      .get('/maintenance-plans')
      .query({ page: 2, limit: 3, sortBy: 'plan.name', sortDir: 'ASC' })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(page1.body.data).toHaveLength(3);
    expect(page2.body.data).toHaveLength(3);
    expect(page1.body.meta.total).toBeGreaterThanOrEqual(6);

    const page1Ids = page1.body.data.map((p: { id: string }) => p.id);
    const page2Ids = page2.body.data.map((p: { id: string }) => p.id);
    expect(page1Ids.filter((id: string) => page2Ids.includes(id))).toHaveLength(
      0,
    );
  });

  it('GET /maintenance-plans/due returns only active plans whose next_due_at has passed', async () => {
    const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const nextYear = new Date(
      Date.now() + 365 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const overdueId = (
      await request(app.getHttpServer())
        .post('/maintenance-plans')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          assetId,
          name: `Overdue-${tag}`,
          intervalDays: 30,
          nextDueAt: yesterday,
        })
        .expect(201)
    ).body.id;

    const notYetDueId = (
      await request(app.getHttpServer())
        .post('/maintenance-plans')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          assetId,
          name: `NotYetDue-${tag}`,
          intervalDays: 30,
          nextDueAt: nextYear,
        })
        .expect(201)
    ).body.id;

    const overdueButInactiveId = (
      await request(app.getHttpServer())
        .post('/maintenance-plans')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          assetId,
          name: `OverdueInactive-${tag}`,
          intervalDays: 30,
          nextDueAt: yesterday,
          active: false,
        })
        .expect(201)
    ).body.id;

    const dueRes = await request(app.getHttpServer())
      .get('/maintenance-plans/due')
      .query({ limit: 100 })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const dueIds = dueRes.body.data.map((p: { id: string }) => p.id);
    expect(dueIds).toContain(overdueId);
    expect(dueIds).not.toContain(notYetDueId);
    expect(dueIds).not.toContain(overdueButInactiveId);
  });

  it('filters the list by assetId, returns an empty page for an unknown asset, and rejects a malformed assetId with 400', async () => {
    const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const { assetTypeId, locationId } = (
      await request(app.getHttpServer())
        .get(`/assets/${assetId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200)
    ).body;
    const otherAssetId = (
      await request(app.getHttpServer())
        .post('/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ assetTypeId, locationId, tag: `MP-e2e-other-${tag}` })
        .expect(201)
    ).body.id;

    const createPlan = (forAssetId: string, name: string) =>
      request(app.getHttpServer())
        .post('/maintenance-plans')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ assetId: forAssetId, name, intervalDays: 30 })
        .expect(201);

    await createPlan(otherAssetId, `Filter-${tag}-other-1`);
    await createPlan(otherAssetId, `Filter-${tag}-other-2`);
    await createPlan(assetId, `Filter-${tag}-main`);

    const otherRes = await request(app.getHttpServer())
      .get('/maintenance-plans')
      .query({ assetId: otherAssetId, limit: 100 })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(otherRes.body.meta.total).toBe(2);
    expect(
      otherRes.body.data.map((p: { assetId: string }) => p.assetId),
    ).toEqual([otherAssetId, otherAssetId]);

    const mainRes = await request(app.getHttpServer())
      .get('/maintenance-plans')
      .query({ assetId, limit: 100 })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    for (const plan of mainRes.body.data) {
      expect(plan.assetId).toBe(assetId);
    }
    expect(mainRes.body.data.map((p: { name: string }) => p.name)).toContain(
      `Filter-${tag}-main`,
    );

    const unknownRes = await request(app.getHttpServer())
      .get('/maintenance-plans')
      .query({ assetId: '00000000-0000-0000-0000-000000000000' })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(unknownRes.body.data).toEqual([]);
    expect(unknownRes.body.meta.total).toBe(0);

    await request(app.getHttpServer())
      .get('/maintenance-plans')
      .query({ assetId: 'not-a-uuid' })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
  });

  describe('tasks embedded in GET /maintenance-plans/:id', () => {
    it('returns tasks ordered by orderIndex, and omits tasks from the list endpoint', async () => {
      const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const planId = (
        await request(app.getHttpServer())
          .post('/maintenance-plans')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ assetId, name: `Tasked-${tag}`, intervalDays: 30 })
          .expect(201)
      ).body.id;

      const taskRepo = dataSource.getRepository(MaintenanceTask);
      await taskRepo.save([
        taskRepo.create({
          planId,
          description: 'Replace filter',
          orderIndex: 2,
        }),
        taskRepo.create({
          planId,
          description: 'Check lubrication',
          orderIndex: 0,
        }),
        taskRepo.create({
          planId,
          description: 'Inspect seals',
          orderIndex: 1,
        }),
      ]);

      const detailRes = await request(app.getHttpServer())
        .get(`/maintenance-plans/${planId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(
        detailRes.body.tasks.map((t: { description: string }) => t.description),
      ).toEqual(['Check lubrication', 'Inspect seals', 'Replace filter']);
      expect(
        detailRes.body.tasks.map((t: { orderIndex: number }) => t.orderIndex),
      ).toEqual([0, 1, 2]);

      const listRes = await request(app.getHttpServer())
        .get('/maintenance-plans')
        .query({ assetId, limit: 100 })
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      const listedPlan = listRes.body.data.find(
        (p: { id: string }) => p.id === planId,
      );
      expect(listedPlan.tasks).toBeUndefined();
    });

    it('returns an empty tasks array for a plan with no tasks', async () => {
      const createRes = await request(app.getHttpServer())
        .post('/maintenance-plans')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          assetId,
          name: `No tasks ${Date.now()}`,
          intervalDays: 30,
        })
        .expect(201);

      const detailRes = await request(app.getHttpServer())
        .get(`/maintenance-plans/${createRes.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(detailRes.body.tasks).toEqual([]);
    });
  });

  describe('task management: POST/PATCH /maintenance-plans/:planId/tasks', () => {
    const NIL_UUID = '00000000-0000-0000-0000-000000000000';

    const createPlan = async (name = `Plan ${Date.now()}-${Math.random()}`) =>
      (
        await request(app.getHttpServer())
          .post('/maintenance-plans')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ assetId, name, intervalDays: 30 })
          .expect(201)
      ).body.id as string;

    const addTask = (planId: string, description: string, token = adminToken) =>
      request(app.getHttpServer())
        .post(`/maintenance-plans/${planId}/tasks`)
        .set('Authorization', `Bearer ${token}`)
        .send({ description });

    const getPlan = async (planId: string) =>
      (
        await request(app.getHttpServer())
          .get(`/maintenance-plans/${planId}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(200)
      ).body;

    it('creates tasks, appends them in order, and returns them in plan details', async () => {
      const planId = await createPlan();

      const first = await addTask(planId, 'Check lubrication').expect(201);
      expect(first.body).toEqual({
        id: expect.any(String),
        description: 'Check lubrication',
        orderIndex: 0,
      });
      expect(first.body.planId).toBeUndefined();

      const second = await addTask(planId, 'Inspect seals').expect(201);
      const third = await addTask(planId, 'Replace filter').expect(201);
      expect(second.body.orderIndex).toBe(1);
      expect(third.body.orderIndex).toBe(2);

      const detail = await getPlan(planId);
      expect(
        detail.tasks.map((t: { description: string }) => t.description),
      ).toEqual(['Check lubrication', 'Inspect seals', 'Replace filter']);
      expect(
        detail.tasks.map((t: { orderIndex: number }) => t.orderIndex),
      ).toEqual([0, 1, 2]);
    });

    it('appends after tasks that were inserted directly, without disturbing them', async () => {
      const planId = await createPlan();
      const taskRepo = dataSource.getRepository(MaintenanceTask);
      const seeded = await taskRepo.save([
        taskRepo.create({ planId, description: 'Seeded A', orderIndex: 0 }),
        taskRepo.create({ planId, description: 'Seeded B', orderIndex: 7 }),
      ]);

      const created = await addTask(planId, 'Appended').expect(201);
      expect(created.body.orderIndex).toBe(8);

      const detail = await getPlan(planId);
      expect(
        detail.tasks.map((t: { description: string }) => t.description),
      ).toEqual(['Seeded A', 'Seeded B', 'Appended']);
      const stored = await taskRepo.findBy({ planId });
      for (const row of seeded) {
        expect(stored.find((t) => t.id === row.id)).toMatchObject({
          description: row.description,
          orderIndex: row.orderIndex,
        });
      }
    });

    it('trims the description', async () => {
      const planId = await createPlan();
      const res = await addTask(planId, '   Grease bearings   ').expect(201);
      expect(res.body.description).toBe('Grease bearings');
    });

    it('gives concurrent creations distinct, gap-free orderIndex values', async () => {
      const planId = await createPlan();

      const responses = await Promise.all(
        Array.from({ length: 6 }, (_, i) => addTask(planId, `Concurrent ${i}`)),
      );
      for (const res of responses) expect(res.status).toBe(201);

      const indexes = responses
        .map((r) => r.body.orderIndex as number)
        .sort((a, b) => a - b);
      expect(indexes).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('edits a description without changing its position or any other task', async () => {
      const planId = await createPlan();
      const a = (await addTask(planId, 'Task A').expect(201)).body;
      const b = (await addTask(planId, 'Task B').expect(201)).body;

      const res = await request(app.getHttpServer())
        .patch(`/maintenance-plans/${planId}/tasks/${a.id}`)
        .set('Authorization', `Bearer ${supervisorToken}`)
        .send({ description: '  Task A (revised)  ' })
        .expect(200);
      expect(res.body).toEqual({
        id: a.id,
        description: 'Task A (revised)',
        orderIndex: 0,
      });

      const detail = await getPlan(planId);
      expect(detail.tasks).toEqual([
        { id: a.id, description: 'Task A (revised)', orderIndex: 0 },
        { id: b.id, description: 'Task B', orderIndex: 1 },
      ]);
    });

    it('does not let a task be edited through a different plan, and leaves it intact', async () => {
      const planA = await createPlan();
      const planB = await createPlan();
      const taskInA = (await addTask(planA, 'Belongs to A').expect(201)).body;
      await addTask(planB, 'Belongs to B').expect(201);

      await request(app.getHttpServer())
        .patch(`/maintenance-plans/${planB}/tasks/${taskInA.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ description: 'Hijacked' })
        .expect(404);

      const a = await getPlan(planA);
      const b = await getPlan(planB);
      expect(a.tasks).toEqual([taskInA]);
      expect(
        b.tasks.map((t: { description: string }) => t.description),
      ).toEqual(['Belongs to B']);
    });

    it('returns 404 for a nonexistent plan or task and 400 for malformed ids', async () => {
      const planId = await createPlan();

      await addTask(NIL_UUID, 'Orphan').expect(404);
      await request(app.getHttpServer())
        .patch(`/maintenance-plans/${NIL_UUID}/tasks/${NIL_UUID}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ description: 'x' })
        .expect(404);
      await request(app.getHttpServer())
        .patch(`/maintenance-plans/${planId}/tasks/${NIL_UUID}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ description: 'x' })
        .expect(404);

      await addTask('not-a-uuid', 'x').expect(400);
      await request(app.getHttpServer())
        .patch(`/maintenance-plans/${planId}/tasks/not-a-uuid`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ description: 'x' })
        .expect(400);

      // No orphan task rows were created for the nonexistent plan.
      expect(
        await dataSource
          .getRepository(MaintenanceTask)
          .countBy({ planId: NIL_UUID }),
      ).toBe(0);
    });

    it('rejects invalid bodies with 400 and creates nothing', async () => {
      const planId = await createPlan();
      const post = (body: Record<string, unknown>) =>
        request(app.getHttpServer())
          .post(`/maintenance-plans/${planId}/tasks`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body);

      await post({}).expect(400);
      await post({ description: '' }).expect(400);
      await post({ description: '   ' }).expect(400);
      await post({ description: 123 }).expect(400);
      await post({ description: 'x'.repeat(256) }).expect(400);
      // orderIndex / planId are server-controlled.
      await post({ description: 'ok', orderIndex: 0 }).expect(400);
      await post({ description: 'ok', planId: NIL_UUID }).expect(400);

      expect((await getPlan(planId)).tasks).toEqual([]);
    });

    it('rejects invalid or position-changing edits with 400 and keeps the task unchanged', async () => {
      const planId = await createPlan();
      const task = (await addTask(planId, 'Stable').expect(201)).body;
      const patch = (body: Record<string, unknown>) =>
        request(app.getHttpServer())
          .patch(`/maintenance-plans/${planId}/tasks/${task.id}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body);

      await patch({}).expect(400);
      await patch({ description: '   ' }).expect(400);
      await patch({ description: 'x'.repeat(256) }).expect(400);
      await patch({ description: 'ok', orderIndex: 5 }).expect(400);
      await patch({ description: 'ok', planId: NIL_UUID }).expect(400);

      expect((await getPlan(planId)).tasks).toEqual([task]);
    });

    it('allows ADMIN and SUPERVISOR but rejects TECHNICIAN, VIEWER and unauthenticated callers', async () => {
      const planId = await createPlan();
      const task = (await addTask(planId, 'Guarded').expect(201)).body;
      await addTask(planId, 'By supervisor', supervisorToken).expect(201);

      for (const token of [technicianToken, viewerToken]) {
        await addTask(planId, 'Nope', token).expect(403);
        await request(app.getHttpServer())
          .patch(`/maintenance-plans/${planId}/tasks/${task.id}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ description: 'Nope' })
          .expect(403);
      }
      await request(app.getHttpServer())
        .post(`/maintenance-plans/${planId}/tasks`)
        .send({ description: 'Nope' })
        .expect(401);
      await request(app.getHttpServer())
        .patch(`/maintenance-plans/${planId}/tasks/${task.id}`)
        .send({ description: 'Nope' })
        .expect(401);

      const detail = await getPlan(planId);
      expect(
        detail.tasks.map((t: { description: string }) => t.description),
      ).toEqual(['Guarded', 'By supervisor']);
    });

    it('still lets every authenticated role read tasks, and deleting the plan cascades to its tasks', async () => {
      const planId = await createPlan();
      await addTask(planId, 'Readable').expect(201);

      const res = await request(app.getHttpServer())
        .get(`/maintenance-plans/${planId}`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(200);
      expect(res.body.tasks).toHaveLength(1);

      await request(app.getHttpServer())
        .delete(`/maintenance-plans/${planId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(
        await dataSource.getRepository(MaintenanceTask).countBy({ planId }),
      ).toBe(0);
    });

    it('does not change plan fields when tasks are added or edited', async () => {
      const planId = await createPlan('Untouched plan');
      const before = await getPlan(planId);
      const task = (await addTask(planId, 'T').expect(201)).body;
      await request(app.getHttpServer())
        .patch(`/maintenance-plans/${planId}/tasks/${task.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ description: 'T2' })
        .expect(200);

      const after = await getPlan(planId);
      const { tasks: _t, ...planAfter } = after;
      const { tasks: _b, ...planBefore } = before;
      expect(planAfter).toEqual(planBefore);
    });
  });
});
