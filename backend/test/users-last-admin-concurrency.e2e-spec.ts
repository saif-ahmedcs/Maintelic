import {
  ConflictException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { AppModule } from './../src/app.module';
import { AuditService } from './../src/audit/audit.service';
import { RequestUser } from './../src/auth/interfaces/request-user.interface';
import { Role, RoleName } from './../src/users/entities/role.entity';
import { User } from './../src/users/entities/user.entity';
import {
  ADMIN_SET_LOCK_KEY,
  ADMIN_SET_LOCK_NAMESPACE,
  lockActiveAdminSet,
} from './../src/users/last-active-admin-lock';
import { UsersService } from './../src/users/users.service';

describe('Users — last-active-admin protection under concurrency (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let usersService: UsersService;
  let auditService: AuditService;
  let jwtService: JwtService;

  let sharedPasswordHash: string;
  let adminRoleSet: Role[];
  let nonAdminRoleSet: Role[];
  let preExistingAdminIds: string[] = [];

  const tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  let seq = 0;

  interface TestUser {
    id: string;
    email: string;
  }
  type Reduction = 'deactivate' | 'demote';
  const REDUCTIONS: Reduction[] = ['deactivate', 'demote'];

  // helpers

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  type Outcome = { ok: true } | { ok: false; error: unknown };
  const settle = (promise: Promise<unknown>): Promise<Outcome> =>
    promise.then(
      () => ({ ok: true }),
      (error: unknown) => ({ ok: false, error }),
    );

  function expectRejectedByGuard(outcome: Outcome) {
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error).toBeInstanceOf(ConflictException);
      expect((outcome.error as ConflictException).message).toBe(
        'At least one active admin is required.',
      );
    }
  }

  const pool: TestUser[] = [];
  let poolCursor = 0;
  let roundStartedAt = new Date();

  async function createUserRow(
    label: string,
    options: { admin?: boolean; active?: boolean } = {},
  ): Promise<TestUser> {
    const index = poolCursor++;
    const active = options.active ?? true;
    const roleNames = options.admin
      ? [RoleName.VIEWER, RoleName.ADMIN]
      : [RoleName.VIEWER];

    if (!pool[index]) {
      const repo = dataSource.getRepository(User);
      const email = `p22-pool${index}-${tag}@example.com`;
      const saved = await repo.save(
        repo.create({
          email,
          name: label,
          passwordHash: sharedPasswordHash,
          isActive: active,
          roles: options.admin ? adminRoleSet : nonAdminRoleSet,
        }),
      );
      pool[index] = { id: saved.id, email };
      return pool[index];
    }

    const user = pool[index];
    await dataSource.query(
      `UPDATE users
          SET is_active = $2, name = $3, must_change_password = false
        WHERE id = $1`,
      [user.id, active, label],
    );
    await dataSource.query(`DELETE FROM user_roles WHERE user_id = $1`, [
      user.id,
    ]);
    await dataSource.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, id FROM roles WHERE name = ANY($2)`,
      [user.id, roleNames],
    );
    return user;
  }

  const createAdmin = (label: string, active = true) =>
    createUserRow(label, { admin: true, active });

  async function createAdmins(count: number): Promise<TestUser[]> {
    return Promise.all(
      Array.from({ length: count }, (_, i) => createAdmin(`admin${i}`)),
    );
  }

  async function freshRound(): Promise<void> {
    await deactivateEveryActiveAdmin();
    poolCursor = 0;
    const [row] = await dataSource.query(`SELECT clock_timestamp() AS now`);
    roundStartedAt = row.now;
  }

  const asActor = (user: TestUser): RequestUser => ({
    id: user.id,
    email: user.email,
    roles: [RoleName.ADMIN],
  });

  function reduce(kind: Reduction, target: TestUser, actor: TestUser) {
    return kind === 'deactivate'
      ? usersService.updateProfile(target.id, { active: false }, asActor(actor))
      : usersService.updateRoles(
          target.id,
          { roles: [RoleName.VIEWER] },
          asActor(actor),
        );
  }

  async function activeAdminIds(): Promise<string[]> {
    const rows: { id: string }[] = await dataSource.query(
      `SELECT u.id FROM users u
         INNER JOIN user_roles ur ON ur.user_id = u.id
         INNER JOIN roles r ON r.id = ur.role_id
        WHERE r.name = 'ADMIN' AND u.is_active = true`,
    );
    return rows.map((row) => row.id);
  }

  async function deactivateEveryActiveAdmin(): Promise<string[]> {
    const ids = await activeAdminIds();
    if (ids.length > 0) {
      await dataSource.query(
        `UPDATE users SET is_active = false WHERE id = ANY($1)`,
        [ids],
      );
    }
    return ids;
  }

  async function userState(id: string) {
    const user = await dataSource
      .getRepository(User)
      .findOneOrFail({ where: { id } });
    return {
      isActive: user.isActive,
      isAdmin: user.roles.some((role) => role.name === RoleName.ADMIN),
    };
  }

  async function userAuditCount(entityId: string): Promise<number> {
    const [row] = await dataSource.query(
      `SELECT count(*)::int AS n FROM audit_logs
        WHERE entity_type = 'User' AND entity_id = $1
          AND action IN ('UPDATE', 'ROLES_UPDATE')
          AND created_at >= $2`,
      [entityId, roundStartedAt],
    );
    return row.n;
  }

  async function advisoryWaiters(): Promise<number> {
    const [row] = await dataSource.query(
      `SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory'
          AND NOT granted
          AND classid::bigint = $1::bigint
          AND objid::bigint = $2::bigint
          AND database = (SELECT oid FROM pg_database
                           WHERE datname = current_database())`,
      [ADMIN_SET_LOCK_NAMESPACE, ADMIN_SET_LOCK_KEY],
    );
    return row.n;
  }

  async function waitForAdvisoryWaiter(timeoutMs = 3000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await advisoryWaiters()) > 0) {
        return true;
      }
      await sleep(25);
    }
    return false;
  }

  function shuffled<T>(items: T[]): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  const randomReduction = (): Reduction =>
    REDUCTIONS[Math.floor(Math.random() * REDUCTIONS.length)];

  async function runForcedInterleaving(
    first: { kind: Reduction; target: TestUser; actor: TestUser },
    second: { kind: Reduction; target: TestUser; actor: TestUser },
  ) {
    const frozen = deferred();
    const release = deferred();
    const realRecord = auditService.record.bind(auditService);
    let alreadyFrozen = false;
    jest.spyOn(auditService, 'record').mockImplementation(async (m, params) => {
      if (
        !alreadyFrozen &&
        params.entityType === 'User' &&
        params.entityId === first.target.id
      ) {
        alreadyFrozen = true;
        frozen.resolve();
        await release.promise;
      }
      return realRecord(m, params);
    });

    let secondSettled = false;
    let firstOutcome!: Promise<Outcome>;
    let secondOutcome!: Promise<Outcome>;
    let sawAdvisoryWaiter = false;
    try {
      firstOutcome = settle(reduce(first.kind, first.target, first.actor));
      await Promise.race([frozen.promise, firstOutcome]);

      secondOutcome = settle(
        reduce(second.kind, second.target, second.actor),
      ).then((outcome) => {
        secondSettled = true;
        return outcome;
      });

      sawAdvisoryWaiter = await waitForAdvisoryWaiter();
      await sleep(250);
      const secondWasBlocked = !secondSettled;
      release.resolve();
      const [firstResult, secondResult] = await Promise.all([
        firstOutcome,
        secondOutcome,
      ]);
      return {
        firstResult,
        secondResult,
        secondWasBlocked,
        sawAdvisoryWaiter,
      };
    } finally {
      release.resolve();
      await Promise.allSettled([firstOutcome, secondOutcome]);
      jest.restoreAllMocks();
    }
  }

  // ------------------------------------------------------------------ setup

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
    usersService = moduleFixture.get(UsersService);
    auditService = moduleFixture.get(AuditService);
    await app.init();
    jwtService = app.get(JwtService, { strict: false });

    sharedPasswordHash = await bcrypt.hash('CorrectHorseBattery9!', 4);
    const roleRepo = dataSource.getRepository(Role);
    adminRoleSet = await roleRepo.find({
      where: { name: In([RoleName.VIEWER, RoleName.ADMIN]) },
    });
    nonAdminRoleSet = await roleRepo.find({
      where: { name: In([RoleName.VIEWER]) },
    });
    expect(adminRoleSet).toHaveLength(2);
    expect(nonAdminRoleSet).toHaveLength(1);

    preExistingAdminIds = await deactivateEveryActiveAdmin();
  });

  beforeEach(async () => {
    await freshRound();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      await deactivateEveryActiveAdmin();
      const ids = pool.filter(Boolean).map((user) => user.id);
      if (ids.length > 0) {
        await dataSource.query(
          `DELETE FROM user_roles
            WHERE user_id = ANY($1)
              AND role_id NOT IN (SELECT id FROM roles WHERE name = 'VIEWER')`,
          [ids],
        );
        await dataSource.query(
          `INSERT INTO user_roles (user_id, role_id)
           SELECT u, r.id FROM unnest($1::uuid[]) AS u, roles r
            WHERE r.name = 'VIEWER' ON CONFLICT DO NOTHING`,
          [ids],
        );
        await dataSource.query(
          `UPDATE users
              SET is_active = true, must_change_password = false
            WHERE id = ANY($1)`,
          [ids],
        );
      }
    } finally {
      if (preExistingAdminIds.length > 0) {
        await dataSource.query(
          `UPDATE users SET is_active = true WHERE id = ANY($1)`,
          [preExistingAdminIds],
        );
      }
      await app.close();
    }
  });

  // ------------------------------------------------- sequential (no overlap)

  describe('sequential attempts', () => {
    it.each(REDUCTIONS)(
      'refuses to %s the only active admin and changes nothing',
      async (kind) => {
        const [only] = await createAdmins(1);

        await expect(reduce(kind, only, only)).rejects.toThrow(
          new ConflictException('At least one active admin is required.'),
        );

        expect(await activeAdminIds()).toEqual([only.id]);
        expect(await userState(only.id)).toEqual({
          isActive: true,
          isAdmin: true,
        });
        expect(await userAuditCount(only.id)).toBe(0);
      },
    );

    it.each(REDUCTIONS)(
      'lets one of two admins be reduced via %s, then refuses to reduce the one left (either way)',
      async (kind) => {
        const [a, b] = await createAdmins(2);

        await reduce(kind, b, a);
        expect(await activeAdminIds()).toEqual([a.id]);

        await expect(reduce('deactivate', a, a)).rejects.toThrow(
          ConflictException,
        );
        await expect(reduce('demote', a, a)).rejects.toThrow(ConflictException);
        // The other admin cannot be used to finish the job either.
        await expect(reduce(kind, a, b)).rejects.toThrow(ConflictException);

        expect(await activeAdminIds()).toEqual([a.id]);
        expect(await userAuditCount(a.id)).toBe(0);
        expect(await userAuditCount(b.id)).toBe(1);
      },
    );

    it('still allows reducing an inactive admin when it is not the last active one', async () => {
      const [active] = await createAdmins(1);
      const dormant = await createAdmin('dormant', false);

      // Removing ADMIN from an already-inactive admin does not reduce the
      // number of ACTIVE admins, so it must stay allowed (unchanged behaviour).
      await usersService.updateRoles(
        dormant.id,
        { roles: [RoleName.VIEWER] },
        asActor(active),
      );

      expect(await activeAdminIds()).toEqual([active.id]);
      expect((await userState(dormant.id)).isAdmin).toBe(false);
    });

    it('allows non-reducing changes to the last admin (rename, keep ADMIN)', async () => {
      const [only] = await createAdmins(1);

      await usersService.updateProfile(
        only.id,
        { name: 'Renamed' },
        asActor(only),
      );
      await usersService.updateRoles(
        only.id,
        { roles: [RoleName.ADMIN, RoleName.SUPERVISOR] },
        asActor(only),
      );

      expect(await activeAdminIds()).toEqual([only.id]);
    });

    it('over HTTP: 409 for the sole admin on PATCH and PUT, 200 once a second admin exists', async () => {
      const [a, b] = await createAdmins(2);
      await dataSource.query(
        `UPDATE users SET is_active = false WHERE id = $1`,
        [b.id],
      );
      const tokenA = jwtService.sign({
        sub: a.id,
        email: a.email,
        roles: [RoleName.ADMIN],
      });

      await request(app.getHttpServer())
        .patch(`/users/${a.id}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ active: false })
        .expect(409);
      await request(app.getHttpServer())
        .put(`/users/${a.id}/roles`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ roles: [RoleName.VIEWER] })
        .expect(409);
      expect(await activeAdminIds()).toEqual([a.id]);

      await dataSource.query(
        `UPDATE users SET is_active = true WHERE id = $1`,
        [b.id],
      );
      await request(app.getHttpServer())
        .patch(`/users/${b.id}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ active: false })
        .expect(200);
      expect(await activeAdminIds()).toEqual([a.id]);
    });
  });

  // ------------------------------------- forced interleavings (deterministic)

  describe('two administrators reducing the admin set at the same time', () => {
    const combos = REDUCTIONS.flatMap((firstKind) =>
      REDUCTIONS.map((secondKind) => [firstKind, secondKind] as const),
    );

    it.each(combos)(
      'mutual: A %s B while B %s A → exactly one succeeds, the other gets 409, one admin remains',
      async (firstKind, secondKind) => {
        const [a, b] = await createAdmins(2);

        // The actors are the targets of each other: the exact shape that can
        // both pass a per-row-locked guard AND deadlock on the audit foreign key.
        const result = await runForcedInterleaving(
          { kind: firstKind, target: b, actor: a },
          { kind: secondKind, target: a, actor: b },
        );

        expect(result.sawAdvisoryWaiter).toBe(true);
        expect(result.secondWasBlocked).toBe(true);
        expect(result.firstResult.ok).toBe(true);
        expectRejectedByGuard(result.secondResult);

        expect(await activeAdminIds()).toEqual([a.id]);
        // The losing transaction rolled back completely: no state change, no audit.
        expect(await userState(a.id)).toEqual({
          isActive: true,
          isAdmin: true,
        });
        expect(await userAuditCount(a.id)).toBe(0);
        expect(await userAuditCount(b.id)).toBe(1);
      },
    );

    it.each(combos)(
      'neutral actor: %s one admin while another is being %s → still only one succeeds',
      async (firstKind, secondKind) => {
        const [a, b] = await createAdmins(2);
        const operator = await createUserRow('operator');

        const result = await runForcedInterleaving(
          { kind: firstKind, target: b, actor: operator },
          { kind: secondKind, target: a, actor: operator },
        );

        expect(result.sawAdvisoryWaiter).toBe(true);
        expect(result.firstResult.ok).toBe(true);
        expectRejectedByGuard(result.secondResult);
        expect(await activeAdminIds()).toEqual([a.id]);
      },
    );

    it('reducing the same admin twice at once (deactivate + demote) lets both through and keeps the others', async () => {
      const [target, keep1, keep2] = await createAdmins(3);

      const outcomes = await Promise.all([
        settle(reduce('deactivate', target, keep1)),
        settle(reduce('demote', target, keep2)),
      ]);

      expect(outcomes.map((o) => o.ok)).toEqual([true, true]);
      expect((await activeAdminIds()).sort()).toEqual(
        [keep1.id, keep2.id].sort(),
      );
      expect(await userState(target.id)).toEqual({
        isActive: false,
        isAdmin: false,
      });
    });
  });

  // ------------------------------------------- repeated, unscripted contention

  describe('stress: unscripted parallel transactions', () => {
    it('two admins reduce each other in parallel, 25 rounds with random operation kinds', async () => {
      for (let round = 0; round < 25; round++) {
        await freshRound();
        const [a, b] = await createAdmins(2);

        const results = await Promise.all(
          shuffled([
            settle(reduce(randomReduction(), b, a)),
            settle(reduce(randomReduction(), a, b)),
          ]),
        );

        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expectRejectedByGuard(results.find((r) => !r.ok)!);
        expect(await activeAdminIds()).toHaveLength(1);
      }
    }, 60000);

    it('five admins each reduced concurrently by a random admin → exactly four succeed, one admin remains', async () => {
      for (let round = 0; round < 6; round++) {
        await freshRound();
        const admins = await createAdmins(5);

        const results = await Promise.all(
          shuffled(admins).map((target) =>
            settle(
              reduce(
                randomReduction(),
                target,
                admins[Math.floor(Math.random() * admins.length)],
              ),
            ),
          ),
        );

        expect(results.filter((r) => r.ok)).toHaveLength(4);
        const failures = results.filter((r) => !r.ok);
        expect(failures).toHaveLength(1);
        expectRejectedByGuard(failures[0]);
        expect(await activeAdminIds()).toHaveLength(1);
      }
    }, 60000);

    it('a ring of three admins (A→B→C→A) reducing in parallel never leaves zero admins', async () => {
      for (let round = 0; round < 8; round++) {
        await freshRound();
        const [a, b, c] = await createAdmins(3);

        const results = await Promise.all([
          settle(reduce(randomReduction(), b, a)),
          settle(reduce(randomReduction(), c, b)),
          settle(reduce(randomReduction(), a, c)),
        ]);

        expect(results.filter((r) => r.ok)).toHaveLength(2);
        expectRejectedByGuard(results.find((r) => !r.ok)!);
        expect(await activeAdminIds()).toHaveLength(1);
      }
    }, 60000);

    it('reductions racing with non-reducing edits and a promotion never leave zero admins and never deadlock', async () => {
      for (let round = 0; round < 8; round++) {
        await freshRound();
        const [a, b] = await createAdmins(2);
        const operator = await createUserRow('operator');
        const promoted = await createUserRow('promoted');

        const results = await Promise.all([
          settle(reduce(randomReduction(), b, a)),
          settle(reduce(randomReduction(), a, b)),
          // Non-reducing work by a neutral actor must neither fail nor be failed by it.
          settle(
            usersService.updateProfile(
              a.id,
              { name: `renamed-${round}` },
              asActor(operator),
            ),
          ),
          settle(
            usersService.updateRoles(
              promoted.id,
              { roles: [RoleName.ADMIN, RoleName.TECHNICIAN] },
              asActor(operator),
            ),
          ),
        ]);

        const [r1, r2, rename, promote] = results;
        expect(rename.ok).toBe(true);
        expect(promote.ok).toBe(true);
        // Depending on interleaving the promotion may land before or after the
        // reductions, so one or both reductions can legitimately succeed; what
        // may never happen is a failure that is not the business-level 409.
        for (const r of [r1, r2]) {
          if (!r.ok) {
            expectRejectedByGuard(r);
          }
        }
        expect((await activeAdminIds()).length).toBeGreaterThanOrEqual(1);
      }
    }, 60000);
  });

  // ------------------------------------------- no unnecessary lock contention

  describe('scope of the lock', () => {
    it('does not block operations that cannot reduce the admin set, but does block those that can', async () => {
      const [a, b] = await createAdmins(2);
      const dormant = await createUserRow('dormant', { active: false });
      const operator = await createUserRow('operator');

      const holder = dataSource.createQueryRunner();
      await holder.connect();
      await holder.startTransaction();
      try {
        await lockActiveAdminSet(holder.manager);

        const within = async <T>(
          promise: Promise<T>,
          ms = 4000,
        ): Promise<T> => {
          let timer: NodeJS.Timeout | undefined;
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`still blocked after ${ms}ms`)),
              ms,
            );
          });
          try {
            return await Promise.race([promise, timeout]);
          } finally {
            clearTimeout(timer); // no dangling timer, no late unhandled rejection
          }
        };

        // None of these can reduce the number of active admins → no waiting.
        await within(
          usersService.updateProfile(
            a.id,
            { name: 'Renamed' },
            asActor(operator),
          ),
        );
        await within(
          usersService.updateProfile(dormant.id, { active: true }, asActor(a)),
        );
        await within(
          usersService.updateRoles(
            b.id,
            { roles: [RoleName.ADMIN, RoleName.TECHNICIAN] },
            asActor(a),
          ),
        );
        await within(
          usersService.createUser(
            {
              email: `p22-created-${tag}-${seq++}@example.com`,
              name: 'Created',
              roles: [RoleName.VIEWER],
            },
            asActor(a),
          ),
        );
        await within(usersService.resetPassword(b.id, asActor(a)));

        // A deactivation, however, must queue behind the lock holder.
        let blockedSettled = false;
        const blocked = settle(reduce('deactivate', b, a)).then((outcome) => {
          blockedSettled = true;
          return outcome;
        });
        expect(await waitForAdvisoryWaiter()).toBe(true);
        await sleep(200);
        expect(blockedSettled).toBe(false);

        await holder.commitTransaction();
        expect((await blocked).ok).toBe(true);
      } finally {
        if (holder.isTransactionActive) {
          await holder.rollbackTransaction();
        }
        await holder.release();
      }
    });

    it('releases the lock when the transaction ends, including after the guard rejects', async () => {
      const [only] = await createAdmins(1);

      await expect(reduce('deactivate', only, only)).rejects.toThrow(
        ConflictException,
      );

      // If the 409 path leaked the lock this second call would hang.
      await expect(reduce('demote', only, only)).rejects.toThrow(
        ConflictException,
      );
      expect(await advisoryWaiters()).toBe(0);
      const [row] = await dataSource.query(
        `SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND granted
            AND classid::bigint = $1::bigint AND objid::bigint = $2::bigint`,
        [ADMIN_SET_LOCK_NAMESPACE, ADMIN_SET_LOCK_KEY],
      );
      expect(row.n).toBe(0);
    });
  });

  // --------------------------------------------------------------- HTTP level

  describe('over HTTP', () => {
    const tokenFor = (user: TestUser) =>
      jwtService.sign({
        sub: user.id,
        email: user.email,
        roles: [RoleName.ADMIN],
      });

    function sendReduction(kind: Reduction, target: TestUser, actor: TestUser) {
      const call =
        kind === 'deactivate'
          ? request(app.getHttpServer())
              .patch(`/users/${target.id}`)
              .send({ active: false })
          : request(app.getHttpServer())
              .put(`/users/${target.id}/roles`)
              .send({ roles: [RoleName.VIEWER] });
      return call.set('Authorization', `Bearer ${tokenFor(actor)}`);
    }

    it.each(REDUCTIONS.flatMap((x) => REDUCTIONS.map((y) => [x, y] as const)))(
      'A %s B while B %s A: one request wins, the other is refused, one admin remains',
      async (kindAB, kindBA) => {
        for (let round = 0; round < 3; round++) {
          await freshRound();
          const [a, b] = await createAdmins(2);

          const [resAB, resBA] = await Promise.all([
            sendReduction(kindAB, b, a),
            sendReduction(kindBA, a, b),
          ]);

          const statuses = [resAB.status, resBA.status].sort();
          // The loser is refused in one of three legitimate ways, depending on
          // how far the winner got before the loser's token was validated:
          //   409 - both were in flight; the loser lost at the guard.
          //   401 - the winner had already deactivated the loser's actor.
          //   403 - the winner had already stripped ADMIN from the loser's actor.
          // What may never happen is a second 200 or a 5xx (e.g. a deadlock).
          expect(statuses[0]).toBe(200);
          expect([401, 403, 409]).toContain(statuses[1]);
          expect(await activeAdminIds()).toHaveLength(1);
        }
      },
      60000,
    );

    it('deactivation through the controller still revokes the target’s refresh tokens when it wins the race', async () => {
      const [a, b] = await createAdmins(2);
      await dataSource.query(
        `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, now() + interval '1 day')`,
        [b.id, `hash-${tag}-${seq++}`],
      );

      await sendReduction('deactivate', b, a).expect(200);

      const [row] = await dataSource.query(
        `SELECT count(*)::int AS live FROM refresh_tokens
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [b.id],
      );
      expect(row.live).toBe(0);
    });
  });
});
