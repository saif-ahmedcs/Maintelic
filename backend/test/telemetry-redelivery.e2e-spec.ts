import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { MicroserviceOptions } from '@nestjs/microservices';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { MqttClient } from 'mqtt';
import { AppModule } from './../src/app.module';
import { RoleName } from './../src/users/entities/role.entity';
import { registerAndLogin } from './utils/register-and-login';
import { poll } from './utils/poll';
import {
  backendMqttMicroserviceOptions,
  connectAsSimulator,
} from './utils/mqtt';

/**
 * MQTT QoS 1 is at-least-once: a lost PUBACK or a broker restart redelivers a
 * message the backend has already stored. The backend cannot tell a
 * redelivery from a new publish except by the reading's identity, which is
 * (asset, recordedAt). Publishing the same payload twice is what the backend
 * sees on a redelivery.
 */
describe('Telemetry redelivery (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let mqttClient: MqttClient;
  let adminToken: string;
  let plantId: string;
  let locationId: string;
  let assetTypeId: string;
  let tag: string;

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
    app.connectMicroservice<MicroserviceOptions>(
      backendMqttMicroserviceOptions(),
    );
    dataSource = moduleFixture.get(DataSource);

    await app.init();
    await app.startAllMicroservices();
    mqttClient = await connectAsSimulator();

    adminToken = (
      await registerAndLogin(app, dataSource, {
        role: RoleName.ADMIN,
        emailPrefix: 'telemetry-redelivery-e2e-admin',
      })
    ).accessToken;

    tag = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const auth = { Authorization: `Bearer ${adminToken}` };

    plantId = (
      await request(app.getHttpServer())
        .post('/plants')
        .set(auth)
        .send({ name: `Redelivery-e2e Plant ${tag}` })
        .expect(201)
    ).body.id;
    locationId = (
      await request(app.getHttpServer())
        .post('/locations')
        .set(auth)
        .send({ plantId, name: `Redelivery-e2e Location ${tag}` })
        .expect(201)
    ).body.id;
    assetTypeId = (
      await request(app.getHttpServer())
        .post('/asset-types')
        .set(auth)
        .send({ name: `Redelivery-e2e Sensor ${tag}` })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await mqttClient.endAsync(true);
    await app.close();
  });

  const createAsset = async (suffix: string): Promise<string> =>
    (
      await request(app.getHttpServer())
        .post('/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ assetTypeId, locationId, tag: `PUMP-${tag}-${suffix}` })
        .expect(201)
    ).body.id;

  const publish = (assetId: string, payload: Record<string, unknown>) =>
    new Promise<void>((resolve, reject) =>
      mqttClient.publish(
        `factory/${plantId}/asset/${assetId}/telemetry`,
        JSON.stringify({ assetId, vibration: 2.2, pressure: 6.0, ...payload }),
        { qos: 1 },
        (err) => (err ? reject(err) : resolve()),
      ),
    );

  const countRows = async (assetId: string): Promise<number> => {
    const rows = await dataSource.query(
      `SELECT count(*)::int AS n FROM telemetry_readings WHERE asset_id = $1`,
      [assetId],
    );
    return rows[0].n;
  };

  const settle = () => new Promise((resolve) => setTimeout(resolve, 1000));

  it('stores a redelivered reading once, and still stores a different reading', async () => {
    const assetId = await createAsset('store-once');
    const base = Date.now();
    const first = {
      temperature: 55,
      recordedAt: new Date(base).toISOString(),
    };
    const second = {
      temperature: 56,
      recordedAt: new Date(base + 1000).toISOString(),
    };

    await publish(assetId, first);
    await publish(assetId, first); // the redelivery
    await publish(assetId, second);

    await poll(async () => ((await countRows(assetId)) >= 2 ? true : null));
    await settle();

    expect(await countRows(assetId)).toBe(2);
    const rows = await dataSource.query(
      `SELECT temperature FROM telemetry_readings WHERE asset_id = $1 ORDER BY recorded_at ASC`,
      [assetId],
    );
    expect(
      rows.map((r: { temperature: string }) => Number(r.temperature)),
    ).toEqual([55, 56]);
  }, 30000);

  it('does not count a redelivered hot reading as another consecutive reading', async () => {
    const assetId = await createAsset('rule');
    const base = Date.now();
    const hot = (n: number) => ({
      temperature: 90,
      recordedAt: new Date(base + n * 1000).toISOString(),
    });
    const getAsset = () =>
      request(app.getHttpServer())
        .get(`/assets/${assetId}`)
        .set('Authorization', `Bearer ${adminToken}`);
    const getAutoWorkOrders = () =>
      request(app.getHttpServer())
        .get(`/work-orders?assetId=${assetId}&source=AUTO`)
        .set('Authorization', `Bearer ${adminToken}`);

    // Two distinct hot readings, one of them delivered twice: 3 deliveries,
    // but never 3 consecutive hot readings.
    await publish(assetId, hot(0));
    await publish(assetId, hot(0));
    await publish(assetId, hot(1));

    await poll(async () => ((await countRows(assetId)) >= 2 ? true : null));
    await settle();

    expect(await countRows(assetId)).toBe(2);
    expect((await getAsset().expect(200)).body.status).toBe('OPERATIONAL');
    expect((await getAutoWorkOrders().expect(200)).body.data).toHaveLength(0);

    // A genuinely new third hot reading still trips the rule.
    await publish(assetId, hot(2));

    const asset = await poll(async () => {
      const res = await getAsset();
      return res.status === 200 && res.body.status === 'CRITICAL'
        ? res.body
        : null;
    });
    expect(asset.status).toBe('CRITICAL');
    expect((await getAutoWorkOrders().expect(200)).body.data).toHaveLength(1);
  }, 30000);
});
