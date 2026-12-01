import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { AuditService } from './../src/audit/audit.service';
import {
  Notification,
  NotificationStatus,
  NotificationType,
} from './../src/notifications/entities/notification.entity';
import { RoleName } from './../src/users/entities/role.entity';
import { registerAndLogin } from './utils/register-and-login';

describe('Notifications audit logging (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let auditService: AuditService;
  let adminToken: string;
  let technicianToken: string;
  let viewerToken: string;
  let technicianId: string;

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
    auditService = moduleFixture.get(AuditService);
    await app.init();

    adminToken = (
      await registerAndLogin(app, dataSource, {
        role: RoleName.ADMIN,
        emailPrefix: 'notif-audit-admin',
      })
    ).accessToken;
    const technician = await registerAndLogin(app, dataSource, {
      role: RoleName.TECHNICIAN,
      emailPrefix: 'notif-audit-tech',
    });
    technicianToken = technician.accessToken;
    viewerToken = (
      await registerAndLogin(app, dataSource, {
        emailPrefix: 'notif-audit-viewer',
      })
    ).accessToken;

    const [{ id }] = await dataSource.query(
      `SELECT id FROM users WHERE email = $1`,
      [technician.email],
    );
    technicianId = id;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  const createNotification = async (
    status: NotificationStatus = NotificationStatus.UNREAD,
  ): Promise<Notification> => {
    const repo = dataSource.getRepository(Notification);
    return repo.save(
      repo.create({
        type: NotificationType.LOW_STOCK,
        relatedEntityType: 'SparePart',
        relatedEntityId: randomUUID(),
        message: 'Notification audit e2e',
        aiNote: null,
        status,
      }),
    );
  };

  const getAuditRows = async (notificationId: string) => {
    const res = await request(app.getHttpServer())
      .get('/audit')
      .query({ entityType: 'Notification', entityId: notificationId })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    return res.body.data as Array<{
      actorUserId: string | null;
      entityType: string;
      entityId: string;
      action: string;
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
      source: string;
    }>;
  };

  it('records one ACKNOWLEDGE audit entry for a successful acknowledge', async () => {
    const notification = await createNotification();

    const res = await request(app.getHttpServer())
      .patch(`/notifications/${notification.id}/acknowledge`)
      .set('Authorization', `Bearer ${technicianToken}`)
      .expect(200);
    expect(res.body.status).toBe(NotificationStatus.ACKNOWLEDGED);

    const rows = await getAuditRows(notification.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: technicianId,
      entityType: 'Notification',
      entityId: notification.id,
      action: 'ACKNOWLEDGE',
      before: { status: NotificationStatus.UNREAD },
      after: { status: NotificationStatus.ACKNOWLEDGED },
      source: 'manual',
    });
  });

  it('records one RESOLVE audit entry for a successful resolve', async () => {
    const notification = await createNotification(
      NotificationStatus.ACKNOWLEDGED,
    );

    const res = await request(app.getHttpServer())
      .patch(`/notifications/${notification.id}/resolve`)
      .set('Authorization', `Bearer ${technicianToken}`)
      .expect(200);
    expect(res.body.status).toBe(NotificationStatus.RESOLVED);

    const rows = await getAuditRows(notification.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: technicianId,
      entityType: 'Notification',
      entityId: notification.id,
      action: 'RESOLVE',
      before: { status: NotificationStatus.ACKNOWLEDGED },
      after: {
        status: NotificationStatus.RESOLVED,
        resolvedByUserId: technicianId,
      },
      source: 'manual',
    });
    expect(rows[0].after?.resolvedAt).toBe(
      new Date(res.body.resolvedAt).toISOString(),
    );
  });

  it('writes no audit entries for rejected operations on a RESOLVED notification', async () => {
    const notification = await createNotification(NotificationStatus.RESOLVED);

    await request(app.getHttpServer())
      .patch(`/notifications/${notification.id}/acknowledge`)
      .set('Authorization', `Bearer ${technicianToken}`)
      .expect(409);
    await request(app.getHttpServer())
      .patch(`/notifications/${notification.id}/resolve`)
      .set('Authorization', `Bearer ${technicianToken}`)
      .expect(409);

    expect(await getAuditRows(notification.id)).toHaveLength(0);
  });

  it('writes no audit entries for a missing notification or a forbidden caller', async () => {
    const missingId = randomUUID();
    await request(app.getHttpServer())
      .patch(`/notifications/${missingId}/acknowledge`)
      .set('Authorization', `Bearer ${technicianToken}`)
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/notifications/${missingId}/resolve`)
      .set('Authorization', `Bearer ${technicianToken}`)
      .expect(404);
    expect(await getAuditRows(missingId)).toHaveLength(0);

    const notification = await createNotification();
    await request(app.getHttpServer())
      .patch(`/notifications/${notification.id}/acknowledge`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/notifications/${notification.id}/resolve`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(403);
    expect(await getAuditRows(notification.id)).toHaveLength(0);
  });

  it('rolls the status change back when the audit write fails', async () => {
    for (const action of ['acknowledge', 'resolve'] as const) {
      const notification = await createNotification();
      jest
        .spyOn(auditService, 'record')
        .mockRejectedValueOnce(new Error('audit write failed'));

      await request(app.getHttpServer())
        .patch(`/notifications/${notification.id}/${action}`)
        .set('Authorization', `Bearer ${technicianToken}`)
        .expect(500);

      const reloaded = await dataSource
        .getRepository(Notification)
        .findOneByOrFail({ id: notification.id });
      expect(reloaded.status).toBe(NotificationStatus.UNREAD);
      expect(reloaded.resolvedAt).toBeNull();
      expect(reloaded.resolvedByUserId).toBeNull();
      expect(await getAuditRows(notification.id)).toHaveLength(0);
    }
  });

  it('produces exactly one RESOLVE audit entry when two resolves race', async () => {
    const notification = await createNotification();

    const statuses = (
      await Promise.all(
        [1, 2].map(() =>
          request(app.getHttpServer())
            .patch(`/notifications/${notification.id}/resolve`)
            .set('Authorization', `Bearer ${technicianToken}`),
        ),
      )
    )
      .map((res) => res.status)
      .sort();

    expect(statuses).toEqual([200, 409]);
    const rows = await getAuditRows(notification.id);
    expect(rows.filter((row) => row.action === 'RESOLVE')).toHaveLength(1);
  });
});
