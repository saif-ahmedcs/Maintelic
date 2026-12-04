import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { ALLOW_WHEN_PASSWORD_CHANGE_REQUIRED_KEY } from './../src/auth/decorators/allow-when-password-change-required.decorator';
import { IS_PUBLIC_KEY } from './../src/auth/decorators/public.decorator';
import { RoleName } from './../src/users/entities/role.entity';
import { PASSWORD, registerAndLogin } from './utils/register-and-login';

const PASSWORD_CHANGE_REQUIRED = 'PasswordChangeRequired';
const NEW_PASSWORD = 'BrandNewPassword123!';

describe('Mandatory password change enforcement (e2e, P2-1)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let jwtService: JwtService;
  let moduleRef: TestingModule;
  let adminToken: string;

  const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const uniqueEmail = (prefix: string) => `${prefix}-${tag}@example.com`;
  const http = () => request(app.getHttpServer());

  const savedLoginLimit = process.env.AUTH_LOGIN_RATE_LIMIT;
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    process.env.AUTH_LOGIN_RATE_LIMIT = '1000';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    moduleRef = moduleFixture;

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    dataSource = moduleFixture.get(DataSource);
    jwtService = moduleFixture.get(JwtService, { strict: false });
    await app.init();

    adminToken = (
      await registerAndLogin(app, dataSource, {
        role: RoleName.ADMIN,
        emailPrefix: `mcp-e2e-admin-${tag}`,
        mintToken: true,
      })
    ).accessToken;
  });

  afterAll(async () => {
    await app.close();
    if (savedLoginLimit === undefined) delete process.env.AUTH_LOGIN_RATE_LIMIT;
    else process.env.AUTH_LOGIN_RATE_LIMIT = savedLoginLimit;
  });

  async function provisionUser(
    prefix: string,
    role: RoleName = RoleName.VIEWER,
  ): Promise<{ id: string; email: string; temporaryPassword: string }> {
    const email = uniqueEmail(prefix);
    const res = await http()
      .post('/users')
      .set(bearer(adminToken))
      .send({ email, name: prefix, roles: [role] })
      .expect(201);
    return {
      id: res.body.id,
      email,
      temporaryPassword: res.body.temporaryPassword,
    };
  }

  async function login(email: string, password: string) {
    const res = await http()
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    const setCookie = (res.headers['set-cookie'] ?? []) as unknown as string[];
    const cookie = setCookie
      .find((c) => c.startsWith('refresh_token='))
      ?.split(';')[0] as string;
    return {
      accessToken: res.body.accessToken as string,
      refreshToken: res.body.refreshToken as string,
      cookie,
      mustChangePassword: res.body.mustChangePassword as boolean,
    };
  }

  async function mustChangeInDb(userId: string): Promise<boolean> {
    const [row] = await dataSource.query(
      `SELECT must_change_password FROM users WHERE id = $1`,
      [userId],
    );
    return row.must_change_password;
  }

  function expectPasswordChangeRequired(res: request.Response) {
    expect(res.status).toBe(403);
    expect(res.body.error).toBe(PASSWORD_CHANGE_REQUIRED);
    expect(res.body.message).toMatch(/change your password/i);
  }

  describe('a user with mustChangePassword = true', () => {
    it('is blocked from normal protected endpoints with a 403 PasswordChangeRequired', async () => {
      const user = await provisionUser('blocked');
      const session = await login(user.email, user.temporaryPassword);
      expect(session.mustChangePassword).toBe(true);

      for (const path of ['/assets', '/plants', '/notifications']) {
        expectPasswordChangeRequired(
          await http().get(path).set(bearer(session.accessToken)),
        );
      }
      expectPasswordChangeRequired(
        await http()
          .post('/client-errors')
          .set(bearer(session.accessToken))
          .send({ message: 'x', route: '/', appVersion: 'dev' }),
      );
    });

    it('is blocked from write endpoints before validation or role checks run', async () => {
      const admin = await provisionUser('blocked-admin', RoleName.ADMIN);
      const session = await login(admin.email, admin.temporaryPassword);

      expectPasswordChangeRequired(
        await http()
          .post('/plants')
          .set(bearer(session.accessToken))
          .send({ not: 'a valid body' }),
      );
      expectPasswordChangeRequired(
        await http().get('/users').set(bearer(session.accessToken)),
      );
    });

    it('cannot bypass the block with a token minted directly, even one claiming mustChangePassword: false', async () => {
      const user = await provisionUser('forged');
      const forged = jwtService.sign(
        {
          sub: user.id,
          email: user.email,
          roles: [RoleName.ADMIN],
          mustChangePassword: false,
        },
        { expiresIn: '15m' },
      );

      expectPasswordChangeRequired(
        await http().get('/assets').set(bearer(forged)),
      );
    });

    it('can still read their own profile, with mustChangePassword = true', async () => {
      const user = await provisionUser('me');
      const session = await login(user.email, user.temporaryPassword);

      const res = await http()
        .get('/auth/me')
        .set(bearer(session.accessToken))
        .expect(200);
      expect(res.body.email).toBe(user.email);
      expect(res.body.mustChangePassword).toBe(true);
    });

    it('can still rotate refresh tokens and log out, and stays flagged', async () => {
      const user = await provisionUser('session');
      const session = await login(user.email, user.temporaryPassword);

      const refreshed = await http()
        .post('/auth/refresh')
        .set('Cookie', session.cookie)
        .expect(200);
      expect(refreshed.body.accessToken).toEqual(expect.any(String));
      expect(refreshed.body.refreshToken).toEqual(expect.any(String));

      expectPasswordChangeRequired(
        await http()
          .get('/assets')
          .set(bearer(refreshed.body.accessToken as string)),
      );

      await http()
        .post('/auth/logout')
        .send({ refreshToken: refreshed.body.refreshToken })
        .expect(204);
      await http()
        .post('/auth/refresh')
        .send({ refreshToken: refreshed.body.refreshToken })
        .expect(401);
      expect(await mustChangeInDb(user.id)).toBe(true);
    });

    it('can still call PATCH /auth/password, and a wrong current password stays a 401 InvalidCurrentPassword', async () => {
      const user = await provisionUser('wrong-current');
      const session = await login(user.email, user.temporaryPassword);

      const res = await http()
        .patch('/auth/password')
        .set(bearer(session.accessToken))
        .send({
          currentPassword: 'TotallyWrongPassword1!',
          newPassword: NEW_PASSWORD,
        })
        .expect(401);
      expect(res.body.error).toBe('InvalidCurrentPassword');
      expect(await mustChangeInDb(user.id)).toBe(true);
    });

    it('regains full access, with the same access token, once the password is changed', async () => {
      const user = await provisionUser('recovers', RoleName.ADMIN);
      const session = await login(user.email, user.temporaryPassword);

      expectPasswordChangeRequired(
        await http().get('/users').set(bearer(session.accessToken)),
      );

      await http()
        .patch('/auth/password')
        .set(bearer(session.accessToken))
        .set('Cookie', session.cookie)
        .send({
          currentPassword: user.temporaryPassword,
          newPassword: NEW_PASSWORD,
        })
        .expect(204);

      expect(await mustChangeInDb(user.id)).toBe(false);

      await http().get('/assets').set(bearer(session.accessToken)).expect(200);
      await http().get('/users').set(bearer(session.accessToken)).expect(200);
      const me = await http()
        .get('/auth/me')
        .set(bearer(session.accessToken))
        .expect(200);
      expect(me.body.mustChangePassword).toBe(false);

      // The kept session still rotates, and the new password signs in
      // without the flag.
      await http()
        .post('/auth/refresh')
        .set('Cookie', session.cookie)
        .expect(200);
      const relogin = await login(user.email, NEW_PASSWORD);
      expect(relogin.mustChangePassword).toBe(false);
      await http().get('/assets').set(bearer(relogin.accessToken)).expect(200);
    });
  });

  describe('an admin password reset takes effect on already-issued access tokens', () => {
    it('blocks a previously-unflagged session on its very next request', async () => {
      const user = await provisionUser('reset-live');
      const first = await login(user.email, user.temporaryPassword);
      await http()
        .patch('/auth/password')
        .set(bearer(first.accessToken))
        .set('Cookie', first.cookie)
        .send({
          currentPassword: user.temporaryPassword,
          newPassword: NEW_PASSWORD,
        })
        .expect(204);
      await http().get('/assets').set(bearer(first.accessToken)).expect(200);

      await http()
        .post(`/users/${user.id}/reset-password`)
        .set(bearer(adminToken))
        .expect(201);

      expectPasswordChangeRequired(
        await http().get('/assets').set(bearer(first.accessToken)),
      );
    });
  });

  describe('users without the flag', () => {
    it('are unaffected, including role-based access control', async () => {
      const viewer = await registerAndLogin(app, dataSource, {
        emailPrefix: `mcp-e2e-viewer-${tag}`,
      });

      await http().get('/assets').set(bearer(viewer.accessToken)).expect(200);
      await http().get('/auth/me').set(bearer(viewer.accessToken)).expect(200);

      // A plain role failure is still the plain role error, not ours.
      const forbidden = await http()
        .get('/users')
        .set(bearer(viewer.accessToken))
        .expect(403);
      expect(forbidden.body.error).not.toBe(PASSWORD_CHANGE_REQUIRED);

      await http().get('/users').set(bearer(adminToken)).expect(200);
    });

    it('can log in with a normal password and are not flagged', async () => {
      const viewer = await registerAndLogin(app, dataSource, {
        emailPrefix: `mcp-e2e-plain-${tag}`,
      });
      const session = await login(viewer.email, PASSWORD);
      expect(session.mustChangePassword).toBe(false);
    });
  });

  describe('the opt-out list', () => {
    it('contains exactly the two endpoints the password-change flow needs', () => {
      const scanner = new MetadataScanner();
      const optedOut: string[] = [];
      const optedOutAndPublic: string[] = [];

      for (const wrapper of moduleRef
        .get(DiscoveryService, { strict: false })
        .getControllers()) {
        const { instance, metatype } = wrapper;
        if (!instance || !metatype) continue;
        const proto = Object.getPrototypeOf(instance);
        for (const method of scanner.getAllMethodNames(proto)) {
          const handler = proto[method];
          const allowed =
            Reflect.getMetadata(
              ALLOW_WHEN_PASSWORD_CHANGE_REQUIRED_KEY,
              handler,
            ) ||
            Reflect.getMetadata(
              ALLOW_WHEN_PASSWORD_CHANGE_REQUIRED_KEY,
              metatype,
            );
          if (!allowed) continue;
          const name = `${metatype.name}.${method}`;
          optedOut.push(name);
          if (Reflect.getMetadata(IS_PUBLIC_KEY, handler)) {
            optedOutAndPublic.push(name);
          }
        }
      }

      expect(optedOut.sort()).toEqual([
        'AuthController.changePassword',
        'AuthController.me',
      ]);
      // Opting out must never be used as a stand-in for @Public().
      expect(optedOutAndPublic).toEqual([]);
    });
  });

  describe('public endpoints', () => {
    it('stay reachable without authentication', async () => {
      await http()
        .get('/health')
        .expect((res) => {
          expect(res.status).not.toBe(401);
          expect(res.status).not.toBe(403);
        });
    });
  });
});
