import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { LocationsService } from './../src/locations/locations.service';
import { User } from './../src/users/entities/user.entity';
import { RoleName } from './../src/users/entities/role.entity';
import { registerAndLogin } from './utils/register-and-login';

describe('Locations (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let adminToken: string;
  let adminEmail: string;
  let viewerToken: string;
  let plantAId: string;
  let plantBId: string;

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

    const admin = await registerAndLogin(app, dataSource, {
      role: RoleName.ADMIN,
      emailPrefix: 'locations-e2e-admin',
    });
    adminToken = admin.accessToken;
    adminEmail = admin.email;
    viewerToken = (
      await registerAndLogin(app, dataSource, {
        emailPrefix: 'locations-e2e-viewer',
      })
    ).accessToken;

    const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

    plantAId = (
      await request(app.getHttpServer())
        .post('/plants')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `Locations-e2e Plant A ${tag}` })
        .expect(201)
    ).body.id;

    plantBId = (
      await request(app.getHttpServer())
        .post('/plants')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `Locations-e2e Plant B ${tag}` })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects unauthenticated requests and blocks VIEWER writes', async () => {
    await request(app.getHttpServer()).get('/locations').expect(401);

    await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ plantId: plantAId, name: 'Should be blocked' })
      .expect(403);
  });

  it('rejects creating a location under a plant that does not exist', async () => {
    await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        plantId: '00000000-0000-0000-0000-000000000000',
        name: 'Orphan',
      })
      .expect(404);
  });

  it('rejects a parent location that belongs to a different plant', async () => {
    const parentRes = await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ plantId: plantAId, name: 'Parent in A' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        plantId: plantBId,
        name: 'Child claiming a parent in A',
        parentLocationId: parentRes.body.id,
      })
      .expect(400);
  });

  it('walks the full CRUD lifecycle, preserving untouched fields on partial update', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ plantId: plantAId, name: 'Area 1' })
      .expect(201);
    const id = createRes.body.id;
    expect(createRes.body.plantId).toBe(plantAId);
    expect(createRes.body.parentLocationId).toBeNull();

    const childRes = await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        plantId: plantAId,
        name: 'Area 1 - Sub Zone',
        parentLocationId: id,
      })
      .expect(201);
    expect(childRes.body.parentLocationId).toBe(id);

    const patchRes = await request(app.getHttpServer())
      .patch(`/locations/${childRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Area 1 - Sub Zone (Renamed)' })
      .expect(200);
    expect(patchRes.body.name).toBe('Area 1 - Sub Zone (Renamed)');
    expect(patchRes.body.parentLocationId).toBe(id);

    await request(app.getHttpServer())
      .delete(`/locations/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(409);

    await request(app.getHttpServer())
      .delete(`/locations/${childRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .delete(`/locations/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('rejects a location being set as its own parent', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ plantId: plantAId, name: 'Self-parent test' })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/locations/${createRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentLocationId: createRes.body.id })
      .expect(400);
  });

  describe('hierarchy cycles on update', () => {
    async function createLocation(
      name: string,
      parentLocationId?: string,
      plantId = plantAId,
    ): Promise<string> {
      const res = await request(app.getHttpServer())
        .post('/locations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ plantId, name, ...(parentLocationId && { parentLocationId }) })
        .expect(201);
      return res.body.id;
    }

    function patch(id: string, body: Record<string, unknown>) {
      return request(app.getHttpServer())
        .patch(`/locations/${id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(body);
    }

    async function getLocation(id: string) {
      const res = await request(app.getHttpServer())
        .get(`/locations/${id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      return res.body;
    }

    it('rejects an indirect cycle and leaves the whole hierarchy unchanged', async () => {
      const tag = `cycle-${Date.now()}`;
      const root = await createLocation(`${tag} root`);
      const child = await createLocation(`${tag} child`, root);
      const grandchild = await createLocation(`${tag} grandchild`, child);

      for (const descendant of [child, grandchild]) {
        const res = await patch(root, {
          name: `${tag} renamed`,
          parentLocationId: descendant,
        }).expect(400);
        expect(res.body.message).toBe(
          'A location cannot be moved under one of its own descendants',
        );
      }

      expect(await getLocation(root)).toMatchObject({
        name: `${tag} root`,
        parentLocationId: null,
      });
      expect(await getLocation(child)).toMatchObject({
        parentLocationId: root,
      });
      expect(await getLocation(grandchild)).toMatchObject({
        parentLocationId: child,
      });
    });

    it('allows moving a location under an unrelated location, and under an ancestor', async () => {
      const tag = `valid-${Date.now()}`;
      const root = await createLocation(`${tag} root`);
      const child = await createLocation(`${tag} child`, root);
      const grandchild = await createLocation(`${tag} grandchild`, child);
      const other = await createLocation(`${tag} other`);

      const moved = await patch(grandchild, {
        parentLocationId: other,
      }).expect(200);
      expect(moved.body.parentLocationId).toBe(other);

      const lifted = await patch(grandchild, {
        parentLocationId: root,
      }).expect(200);
      expect(lifted.body.parentLocationId).toBe(root);
    });

    it('rejects a parent from another plant on update and changes nothing', async () => {
      const tag = `xplant-${Date.now()}`;
      const location = await createLocation(`${tag} location`);
      const foreign = await createLocation(
        `${tag} foreign`,
        undefined,
        plantBId,
      );

      await patch(location, {
        name: `${tag} renamed`,
        parentLocationId: foreign,
      }).expect(400);

      expect(await getLocation(location)).toMatchObject({
        name: `${tag} location`,
        parentLocationId: null,
      });
    });

    it('cannot be tricked into a cycle by concurrent opposite moves', async () => {
      const service = app.get(LocationsService);
      const admin = await dataSource
        .getRepository(User)
        .findOneByOrFail({ email: adminEmail });
      const actor = {
        id: admin.id,
        email: admin.email,
        roles: [RoleName.ADMIN],
      };

      const pairs = 10;
      for (let i = 0; i < pairs; i++) {
        const tag = `race-${i}-${Date.now()}`;
        const a = await service.create(
          { plantId: plantAId, name: `${tag} a` },
          actor,
        );
        const b = await service.create(
          { plantId: plantAId, name: `${tag} b` },
          actor,
        );

        const results = await Promise.allSettled([
          service.update(a.id, { parentLocationId: b.id }, actor),
          service.update(b.id, { parentLocationId: a.id }, actor),
        ]);

        expect(results.map((result) => result.status).sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const [locA, locB] = [await getLocation(a.id), await getLocation(b.id)];
        expect(
          (locA.parentLocationId === b.id) !== (locB.parentLocationId === a.id),
        ).toBe(true);
      }
    });
  });

  it('allows detaching a location from its parent via parentLocationId: null', async () => {
    const parentRes = await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ plantId: plantAId, name: 'Detach-parent test parent' })
      .expect(201);

    const childRes = await request(app.getHttpServer())
      .post('/locations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        plantId: plantAId,
        name: 'Detach-parent test child',
        parentLocationId: parentRes.body.id,
      })
      .expect(201);

    const detachRes = await request(app.getHttpServer())
      .patch(`/locations/${childRes.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentLocationId: null })
      .expect(200);

    expect(detachRes.body.parentLocationId).toBeNull();
  });

  it('paginates correctly: page 2 returns different records than page 1', async () => {
    const tag = `pg-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    for (let i = 0; i < 6; i++) {
      await request(app.getHttpServer())
        .post('/locations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ plantId: plantAId, name: `${tag}-${i}` })
        .expect(201);
    }

    const page1 = await request(app.getHttpServer())
      .get('/locations')
      .query({ page: 1, limit: 3, sortBy: 'location.name', sortDir: 'ASC' })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const page2 = await request(app.getHttpServer())
      .get('/locations')
      .query({ page: 2, limit: 3, sortBy: 'location.name', sortDir: 'ASC' })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(page1.body.data).toHaveLength(3);
    expect(page2.body.data).toHaveLength(3);
    expect(page1.body.meta.total).toBeGreaterThanOrEqual(6);

    const page1Ids = page1.body.data.map((l: { id: string }) => l.id);
    const page2Ids = page2.body.data.map((l: { id: string }) => l.id);
    expect(page1Ids.filter((id: string) => page2Ids.includes(id))).toHaveLength(
      0,
    );
  });
});
