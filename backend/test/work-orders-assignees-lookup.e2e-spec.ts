import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { RoleName } from './../src/users/entities/role.entity';
import { seedUser } from './utils/register-and-login';

interface TestUser {
  id: string;
  email: string;
  token: string;
}

interface AssigneeRow {
  id: string;
  name: string | null;
  email: string;
}

describe('Work order assignee lookup (P2-3, e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let admin: TestUser;
  let supervisor: TestUser;
  let technician: TestUser;
  let viewer: TestUser;
  let assetId: string;

  const http = () => request(app.getHttpServer());
  const auth = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });

  async function makeUser(prefix: string, role?: RoleName): Promise<TestUser> {
    const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
    const user = await seedUser(dataSource, { email, role });
    const token = app
      .get(JwtService, { strict: false })
      .sign(
        { sub: user.id, email, roles: role ? [role] : [] },
        { expiresIn: '15m' },
      );
    return { id: user.id, email, token };
  }

  async function fetchAllAssignees(actor: TestUser): Promise<AssigneeRow[]> {
    const rows: AssigneeRow[] = [];
    let page = 1;
    let totalPages = 1;
    do {
      const res = await http()
        .get('/work-orders/assignees')
        .query({ page, limit: 100 })
        .set(auth(actor))
        .expect(200);
      rows.push(...res.body.data);
      totalPages = res.body.meta.totalPages;
      page += 1;
    } while (page <= totalPages);
    return rows;
  }

  async function createWorkOrder(): Promise<string> {
    const res = await http()
      .post('/work-orders')
      .set(auth(supervisor))
      .send({ assetId, description: 'P2-3 e2e work order', priority: 'HIGH' })
      .expect(201);
    return res.body.id;
  }

  const assign = (woId: string, actor: TestUser, assignedToUserId?: string) =>
    http()
      .patch(`/work-orders/${woId}/assign`)
      .set(auth(actor))
      .send(assignedToUserId ? { assignedToUserId } : {});

  const getWorkOrder = async (id: string) =>
    (await http().get(`/work-orders/${id}`).set(auth(admin)).expect(200)).body;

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

    admin = await makeUser('p23-admin', RoleName.ADMIN);
    supervisor = await makeUser('p23-super', RoleName.SUPERVISOR);
    technician = await makeUser('p23-tech', RoleName.TECHNICIAN);
    viewer = await makeUser('p23-viewer', RoleName.VIEWER);

    const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const plantId = (
      await http()
        .post('/plants')
        .set(auth(admin))
        .send({ name: `P23 Plant ${tag}` })
        .expect(201)
    ).body.id;
    const locationId = (
      await http()
        .post('/locations')
        .set(auth(admin))
        .send({ plantId, name: `P23 Location ${tag}` })
        .expect(201)
    ).body.id;
    const assetTypeId = (
      await http()
        .post('/asset-types')
        .set(auth(admin))
        .send({ name: `P23 Pump ${tag}` })
        .expect(201)
    ).body.id;
    assetId = (
      await http()
        .post('/assets')
        .set(auth(admin))
        .send({ assetTypeId, locationId, tag: `P23-${tag}` })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /work-orders/assignees access', () => {
    it('rejects an unauthenticated request with 401', async () => {
      await http().get('/work-orders/assignees').expect(401);
    });

    it.each([
      ['ADMIN', () => admin],
      ['SUPERVISOR', () => supervisor],
    ])('lets a %s read the lookup', async (_role, actor) => {
      const res = await http()
        .get('/work-orders/assignees')
        .set(auth(actor()))
        .expect(200);
      expect(res.body.meta).toEqual(
        expect.objectContaining({ page: 1, limit: 20 }),
      );
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it.each([
      ['TECHNICIAN', () => technician],
      ['VIEWER', () => viewer],
    ])('forbids a %s with 403', async (_role, actor) => {
      await http().get('/work-orders/assignees').set(auth(actor())).expect(403);
    });

    it('forbids a token with no roles with 403', async () => {
      const noRole = await makeUser('p23-norole');
      await http().get('/work-orders/assignees').set(auth(noRole)).expect(403);
    });

    it('is not swallowed by GET /work-orders/:id (no 400 invalid-uuid)', async () => {
      const res = await http()
        .get('/work-orders/assignees')
        .set(auth(supervisor));
      expect(res.status).toBe(200);
    });

    it.each([['role=ADMIN'], ['active=false'], ['email=x']])(
      'rejects the unsupported filter %s with 400 (no role/state enumeration)',
      async (qs) => {
        await http()
          .get(`/work-orders/assignees?${qs}`)
          .set(auth(supervisor))
          .expect(400);
      },
    );
  });

  describe('GET /work-orders/assignees contents', () => {
    it('lists active ADMIN, SUPERVISOR and TECHNICIAN users, and excludes VIEWER-only, deactivated and role-less users', async () => {
      const eligibleAdmin = await makeUser('p23-el-admin', RoleName.ADMIN);
      const eligibleTech = await makeUser('p23-el-tech', RoleName.TECHNICIAN);
      const viewerOnly = await makeUser('p23-viewer-only', RoleName.VIEWER);
      const noRoles = await makeUser('p23-no-roles');
      const deactivated = await makeUser('p23-deact', RoleName.TECHNICIAN);
      await http()
        .patch(`/users/${deactivated.id}`)
        .set(auth(admin))
        .send({ active: false })
        .expect(200);

      const ids = (await fetchAllAssignees(supervisor)).map((u) => u.id);

      expect(ids).toEqual(
        expect.arrayContaining([
          admin.id,
          supervisor.id,
          technician.id,
          eligibleAdmin.id,
          eligibleTech.id,
        ]),
      );
      expect(ids).not.toContain(viewer.id);
      expect(ids).not.toContain(viewerOnly.id);
      expect(ids).not.toContain(noRoles.id);
      expect(ids).not.toContain(deactivated.id);
    });

    it('returns identical results to an ADMIN and a SUPERVISOR', async () => {
      const asAdmin = (await fetchAllAssignees(admin)).map((u) => u.id).sort();
      const asSupervisor = (await fetchAllAssignees(supervisor))
        .map((u) => u.id)
        .sort();
      expect(asSupervisor).toEqual(asAdmin);
    });

    it('lists a user holding several eligible roles exactly once, with a matching total', async () => {
      const multi = await makeUser('p23-multi', RoleName.TECHNICIAN);
      await http()
        .put(`/users/${multi.id}/roles`)
        .set(auth(admin))
        .send({ roles: [RoleName.SUPERVISOR, RoleName.TECHNICIAN] })
        .expect(200);

      const rows = await fetchAllAssignees(supervisor);
      const ids = rows.map((u) => u.id);

      expect(ids.filter((id) => id === multi.id)).toHaveLength(1);
      expect(new Set(ids).size).toBe(ids.length);

      const first = await http()
        .get('/work-orders/assignees')
        .query({ limit: 1 })
        .set(auth(supervisor))
        .expect(200);
      expect(first.body.meta.total).toBe(ids.length);
    });

    it('exposes only id, name and email: no roles, account state, timestamps or credentials', async () => {
      const res = await http()
        .get('/work-orders/assignees')
        .query({ limit: 100 })
        .set(auth(supervisor))
        .expect(200);

      expect(res.body.data.length).toBeGreaterThan(0);
      for (const row of res.body.data) {
        expect(Object.keys(row).sort()).toEqual(['email', 'id', 'name']);
      }
      expect(JSON.stringify(res.body)).not.toContain('$2b$');
    });

    it('stops listing a user as soon as they are deactivated or lose every eligible role', async () => {
      const toDeactivate = await makeUser('p23-drop-a', RoleName.TECHNICIAN);
      const toDemote = await makeUser('p23-drop-b', RoleName.TECHNICIAN);
      expect((await fetchAllAssignees(supervisor)).map((u) => u.id)).toEqual(
        expect.arrayContaining([toDeactivate.id, toDemote.id]),
      );

      await http()
        .patch(`/users/${toDeactivate.id}`)
        .set(auth(admin))
        .send({ active: false })
        .expect(200);
      await http()
        .put(`/users/${toDemote.id}/roles`)
        .set(auth(admin))
        .send({ roles: [RoleName.VIEWER] })
        .expect(200);

      const ids = (await fetchAllAssignees(supervisor)).map((u) => u.id);
      expect(ids).not.toContain(toDeactivate.id);
      expect(ids).not.toContain(toDemote.id);
    });

    it('paginates with a stable order and no overlap between pages', async () => {
      const page1 = await http()
        .get('/work-orders/assignees')
        .query({ page: 1, limit: 2, sortDir: 'ASC' })
        .set(auth(supervisor))
        .expect(200);
      const page2 = await http()
        .get('/work-orders/assignees')
        .query({ page: 2, limit: 2, sortDir: 'ASC' })
        .set(auth(supervisor))
        .expect(200);

      const first = page1.body.data.map((u: AssigneeRow) => u.id);
      const second = page2.body.data.map((u: AssigneeRow) => u.id);
      expect(first).toHaveLength(2);
      expect(second.filter((id: string) => first.includes(id))).toEqual([]);
      const emails: string[] = page1.body.data.map((u: AssigneeRow) => u.email);
      expect([...emails].sort()).toEqual(emails);
    });
  });

  describe('SUPERVISOR is not granted user administration', () => {
    it('still cannot list, create, edit, reset or re-role users', async () => {
      const target = await makeUser('p23-target', RoleName.TECHNICIAN);

      await http().get('/users').set(auth(supervisor)).expect(403);
      await http()
        .post('/users')
        .set(auth(supervisor))
        .send({
          email: `p23-new-${Date.now()}@example.com`,
          name: 'Nope',
          roles: [RoleName.VIEWER],
        })
        .expect(403);
      await http()
        .patch(`/users/${target.id}`)
        .set(auth(supervisor))
        .send({ name: 'Renamed', active: false })
        .expect(403);
      await http()
        .post(`/users/${target.id}/reset-password`)
        .set(auth(supervisor))
        .expect(403);
      await http()
        .put(`/users/${target.id}/roles`)
        .set(auth(supervisor))
        .send({ roles: [RoleName.ADMIN] })
        .expect(403);

      const ids = (await fetchAllAssignees(admin)).map((u) => u.id);
      expect(ids).toContain(target.id);
    });
  });

  describe('assignment through the picker flow (backend policy unchanged)', () => {
    it('lets a SUPERVISOR pick a user from the lookup and assign a work order to them', async () => {
      const woId = await createWorkOrder();
      const candidates = await fetchAllAssignees(supervisor);
      const pick = candidates.find((u) => u.id === technician.id);
      expect(pick).toBeDefined();

      const res = await assign(woId, supervisor, pick!.id).expect(200);

      expect(res.body.status).toBe('ASSIGNED');
      expect(res.body.assignedToUserId).toBe(technician.id);
    });

    it('lets an ADMIN pick a user from the lookup and assign a work order to them', async () => {
      const woId = await createWorkOrder();
      const candidates = await fetchAllAssignees(admin);
      const pick = candidates.find((u) => u.id === supervisor.id);
      expect(pick).toBeDefined();

      const res = await assign(woId, admin, pick!.id).expect(200);

      expect(res.body.assignedToUserId).toBe(supervisor.id);
    });

    it('lets a SUPERVISOR reassign a work order that is already assigned', async () => {
      const woId = await createWorkOrder();
      await assign(woId, supervisor, technician.id).expect(200);

      const res = await assign(woId, supervisor, admin.id).expect(200);

      expect(res.body.assignedToUserId).toBe(admin.id);
    });

    it('forbids a TECHNICIAN from assigning a work order to someone else', async () => {
      const woId = await createWorkOrder();

      await assign(woId, technician, supervisor.id).expect(403);

      expect((await getWorkOrder(woId)).status).toBe('OPEN');
    });

    it('forbids a VIEWER from assigning a work order at all', async () => {
      const woId = await createWorkOrder();

      await assign(woId, viewer, technician.id).expect(403);
      await assign(woId, viewer).expect(403);

      expect((await getWorkOrder(woId)).status).toBe('OPEN');
    });

    it('still rejects a VIEWER-only target and a deactivated target with 409, even if sent by hand', async () => {
      const woId = await createWorkOrder();
      const viewerOnly = await makeUser('p23-hand-viewer', RoleName.VIEWER);
      const deactivated = await makeUser('p23-hand-deact', RoleName.TECHNICIAN);
      await http()
        .patch(`/users/${deactivated.id}`)
        .set(auth(admin))
        .send({ active: false })
        .expect(200);

      await assign(woId, supervisor, viewerOnly.id).expect(409);
      await assign(woId, supervisor, deactivated.id).expect(409);
      await assign(
        woId,
        supervisor,
        '00000000-0000-4000-8000-000000000000',
      ).expect(404);

      const wo = await getWorkOrder(woId);
      expect(wo.status).toBe('OPEN');
      expect(wo.assignedToUserId).toBeNull();
    });
  });
});
