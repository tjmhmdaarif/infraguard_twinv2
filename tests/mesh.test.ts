import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORK_DIR = mkdtempSync(path.join(tmpdir(), 'infraguard-mesh-'));
process.env.NODE_ENV = 'production';
process.env.RENDER_DISK_PATH = WORK_DIR;
process.env.ADMIN_EMAILS = 'admin@example.com';
process.env.VAULT_MASTER_KEY = Buffer.alloc(32, 9).toString('base64');
process.env.DEVICE_JWT_SECRET = 'test-device-jwt_secret_0123456789';
process.env.FEATURE_FLAGS = JSON.stringify({
  vault_rbac: true,
  multi_llm_router: true,
  multi_node_failover: true,
  elephant_goldfish_ml: true,
});
process.env.OLLAMA_URL = 'http://127.0.0.1:1';

const { createApp } = await import('../server.ts');
const { db, upsertEmailUser } = await import('../server/db.ts');
const { createSessionForUser } = await import('../server/emailOtp.ts');
const { signDeviceToken } = await import('../server/platform/mesh.ts');

// Isolate the shared Redis mesh store: a previous run or manual failover can leave
// mesh:state behind, which would corrupt the epoch/active_substitute assertions below.
try {
  const { createClient } = await import('redis');
  const redis = createClient({ url: process.env.REDIS_URL || 'redis://localhost:6379', RESP: 2 });
  await redis.connect();
  const stale = await redis.keys('mesh:*');
  for (const key of stale) await redis.del(key);
  await redis.quit();
} catch {
  // Redis is optional; the test still runs on the SQLite fallback.
}

const app = await createApp();
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve, reject) => {
  server.once('listening', () => resolve());
  server.once('error', reject);
});
const base = `http://127.0.0.1:${String((server.address() as { port: number }).port)}`;

const adminUser = upsertEmailUser('admin@example.com');
db.prepare("UPDATE users SET role = 'ADMIN' WHERE id = ?").run(adminUser.id);
const adminCookie = `ig_session=${createSessionForUser(adminUser).token}`;

async function req(
  method: string,
  pathname: string,
  options: { cookie?: string; body?: unknown; token?: string; epoch?: number } = {}
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.epoch !== undefined) headers['X-Epoch-Id'] = String(options.epoch);
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const bridge = 'BRG-GODAVARI-01';
const sensor = 'SEN-07';
const sampleP1 = Date.now() - 200000;
const sampleP0 = Date.now() - 100000;
let electedNode = '';

test('Phase 2: mesh initializes with a 5-node master/slave topology', async () => {
  const response = await req('GET', '/api/mesh/status', { cookie: adminCookie });
  assert.equal(response.status, 200);
  assert.equal(response.body.current_epoch, 1);
  assert.equal(response.body.active_substitute, null);
  assert.equal(response.body.nodes.length, 5);
  const master = response.body.nodes.find((n: any) => n.node_id === 'NODE-Z5-BASE');
  assert.equal(master.role, 'MASTER_GATEWAY');
  assert.equal(master.gateway_capable, true);
  const candidates = response.body.nodes.filter((n: any) => n.gateway_capable);
  assert.equal(candidates.length, 3); // master + Z1 + Z4
});

test('Phase 2: 6s master cutoff deterministically elects a substitute master and increments epoch', async () => {
  const response = await req('POST', '/api/admin/mesh/simulate-cutoff', { cookie: adminCookie });
  assert.equal(response.status, 200);
  assert.equal(response.body.result.elected, true);
  assert.equal(response.body.result.epoch, 2);
  assert.ok(['NODE-Z4-PYLON', 'NODE-Z1-NORTH'].includes(response.body.result.node_id));
  electedNode = response.body.result.node_id;

  const mesh = response.body.mesh;
  assert.equal(mesh.current_epoch, 2);
  assert.equal(mesh.active_substitute, response.body.result.node_id);
  const substitute = mesh.nodes.find((n: any) => n.node_id === response.body.result.node_id);
  assert.equal(substitute.role, 'SUBSTITUTE_MASTER');
  const master = mesh.nodes.find((n: any) => n.node_id === 'NODE-Z5-BASE');
  assert.equal(master.role, 'SLAVE_SENSOR');
});

test('Phase 2: stale epoch replay is rejected with 409 and counted', async () => {
  const token = signDeviceToken({ sub: 'NODE-Z4-PYLON', epoch: 1 });
  const before = (await req('GET', '/api/mesh/status', { cookie: adminCookie })).body.counters;

  const response = await req('POST', '/api/telemetry/override', {
    cookie: adminCookie,
    token,
    epoch: 1,
    body: {
      bridge_id: bridge,
      sensor_id: sensor,
      sample_timestamp_ms: Date.now() - 300000,
      value: 4321,
      unit: 'kN',
      priority: 0,
    },
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.error, 'stale_epoch');
  assert.equal(response.body.current_epoch, 2);

  const after = (await req('GET', '/api/mesh/status', { cookie: adminCookie })).body.counters;
  assert.equal(after.rejected, before.rejected + 1);
});

test('Phase 2: priority-0 flushes ahead of priority-1 backlog and duplicates are idempotent', async () => {
  const token = signDeviceToken({ sub: 'NODE-Z4-PYLON', epoch: 2 });
  const batch = {
    bridge_id: bridge,
    sensor_id: sensor,
    readings: [
      { bridge_id: bridge, sensor_id: sensor, sample_timestamp_ms: sampleP1, value: 4100, unit: 'kN', priority: 1 },
      { bridge_id: bridge, sensor_id: sensor, sample_timestamp_ms: sampleP0, value: 4250, unit: 'kN', priority: 0 },
    ],
  };

  // Single endpoint takes one sample per call; exercise P1 then P0 in order.
  const queued = await req('POST', '/api/telemetry/override', {
    cookie: adminCookie,
    token,
    epoch: 2,
    body: { ...batch.readings[0] },
  });
  assert.equal(queued.status, 200);
  assert.equal(queued.body.results[0].result, 'queued');

  const immediate = await req('POST', '/api/telemetry/override', {
    cookie: adminCookie,
    token,
    epoch: 2,
    body: { ...batch.readings[1] },
  });
  assert.equal(immediate.status, 200);
  assert.equal(immediate.body.results[0].result, 'flushed');

  const inbox = db.prepare(
    'SELECT sensor_id, sample_timestamp_ms, priority, status, processed_at FROM override_inbox WHERE sensor_id = ? ORDER BY sample_timestamp_ms'
  ).all(sensor) as any[];
  const p1 = inbox.find((row) => row.sample_timestamp_ms === sampleP1);
  const p0 = inbox.find((row) => row.sample_timestamp_ms === sampleP0);
  assert.equal(p1.status, 'QUEUED');
  assert.equal(p1.processed_at, null);
  assert.equal(p0.status, 'FLUSHED');

  const status = (await req('GET', '/api/mesh/status', { cookie: adminCookie })).body;
  assert.equal(status.queue_depth, 1);
  assert.equal(status.counters.received, 2);
  assert.equal(status.counters.flushed, 1);

  // Duplicate replay of the flushed P0 sample is idempotent.
  const duplicate = await req('POST', '/api/telemetry/override', {
    cookie: adminCookie,
    token,
    epoch: 2,
    body: { ...batch.readings[1] },
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.results[0].result, 'duplicate');
  assert.equal((await req('GET', '/api/mesh/status', { cookie: adminCookie })).body.counters.duplicates, 1);

  const flushed = await req('POST', '/api/admin/mesh/flush', { cookie: adminCookie });
  assert.equal(flushed.status, 200);
  assert.equal(flushed.body.flushed.flushed, 1);
  assert.equal(flushed.body.flushed.remaining, 0);

  const afterFlush = db.prepare(
    'SELECT status, processed_at FROM override_inbox WHERE sensor_id = ? AND sample_timestamp_ms = ?'
  ).get(sensor, sampleP1) as any;
  assert.equal(afterFlush.status, 'FLUSHED');
  assert.ok(Date.parse(afterFlush.processed_at) > Date.parse(p0.processed_at));
});

test('Phase 2: manual master restore increments the epoch and re-anchors the gateway', async () => {
  const restored = await req('POST', '/api/admin/mesh/restore-master', { cookie: adminCookie });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.result.epoch, 3);
  assert.equal(restored.body.mesh.active_substitute, null);
  const master = restored.body.mesh.nodes.find((n: any) => n.node_id === 'NODE-Z5-BASE');
  assert.equal(master.role, 'MASTER_GATEWAY');
  const elected = restored.body.mesh.nodes.find((n: any) => n.node_id === electedNode);
  assert.equal(elected.role, 'SLAVE_SENSOR');

  const stale = await req('POST', '/api/telemetry/override', {
    cookie: adminCookie,
    token: signDeviceToken({ sub: 'NODE-Z4-PYLON', epoch: 2 }),
    epoch: 2,
    body: {
      bridge_id: bridge,
      sensor_id: sensor,
      sample_timestamp_ms: Date.now() - 400000,
      value: 4400,
      unit: 'kN',
      priority: 0,
    },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'stale_epoch');
  assert.equal(stale.body.current_epoch, 3);
});

test('Phase 2: device beacons refresh node health and unauthenticated override is rejected', async () => {
  const noToken = await req('POST', '/api/telemetry/override', {
    epoch: 3,
    body: {
      bridge_id: bridge,
      sensor_id: sensor,
      sample_timestamp_ms: Date.now() - 500000,
      value: 4500,
      unit: 'kN',
      priority: 0,
    },
  });
  assert.equal(noToken.status, 401);

  const beacon = await req('POST', '/api/mesh/beacon', {
    token: signDeviceToken({ sub: 'NODE-Z4-PYLON', epoch: 3 }),
    body: { cellular_up: 1, battery_pct: 88, rssi: -78 },
  });
  assert.equal(beacon.status, 200);
  assert.equal(beacon.body.node.battery_pct, 88);

  const status = (await req('GET', '/api/mesh/status', { cookie: adminCookie })).body;
  const z4 = status.nodes.find((n: any) => n.node_id === 'NODE-Z4-PYLON');
  assert.equal(z4.battery_pct, 88);
  assert.equal(z4.cellular_up, true);
});

test('Phase 2: soak test - 1280 unique overrides, 250 duplicates, zero loss', async () => {
  const token = signDeviceToken({ sub: 'NODE-Z4-PYLON', epoch: 3 });
  const startMs = Date.now() - 3 * 3600_000;
  const p1Timestamps = Array.from({ length: 1200 }, (_, index) => startMs + index * 1000);
  const p0Timestamps = Array.from({ length: 80 }, (_, index) => startMs + 2_000_000 + index * 1000);
  const rangeStart = new Date(startMs).toISOString();
  const rangeEnd = new Date(startMs + 3_600_000).toISOString();

  const countInRange = () =>
    (
      db
        .prepare(
          'SELECT COUNT(*) AS n FROM telemetry_readings WHERE sensor_id = ? AND timestamp >= ? AND timestamp <= ?'
        )
        .get(sensor, rangeStart, rangeEnd) as { n: number }
    ).n;
  const distinctInRange = () =>
    (
      db
        .prepare(
          'SELECT COUNT(DISTINCT timestamp) AS n FROM telemetry_readings WHERE sensor_id = ? AND timestamp >= ? AND timestamp <= ?'
        )
        .get(sensor, rangeStart, rangeEnd) as { n: number }
    ).n;

  const before = (await req('GET', '/api/mesh/status', { cookie: adminCookie })).body.counters;
  const flushBefore = await req('POST', '/api/admin/mesh/flush', { cookie: adminCookie });
  assert.equal(flushBefore.body.flushed.remaining, 0);
  const baselineTelemetry = countInRange();

  for (let index = 0; index < p1Timestamps.length; index += 40) {
    const readings = p1Timestamps.slice(index, index + 40).map((timestamp) => ({
      bridge_id: bridge,
      sensor_id: sensor,
      sample_timestamp_ms: timestamp,
      value: 4000 + (index % 97),
      unit: 'kN',
      priority: 1,
    }));
    const response = await req('POST', '/api/telemetry/override', {
      cookie: adminCookie,
      token,
      epoch: 3,
      body: { readings },
    });
    assert.equal(response.status, 200);
    assert.ok(response.body.results.every((row: any) => row.result === 'queued'));
  }

  const duplicateBatch = await req('POST', '/api/telemetry/override', {
    cookie: adminCookie,
    token,
    epoch: 3,
    body: {
      readings: p1Timestamps.slice(0, 250).map((timestamp) => ({
        bridge_id: bridge,
        sensor_id: sensor,
        sample_timestamp_ms: timestamp,
        value: 4100,
        unit: 'kN',
        priority: 1,
      })),
    },
  });
  assert.equal(duplicateBatch.status, 200);
  assert.ok(duplicateBatch.body.results.every((row: any) => row.result === 'duplicate'));

  const urgentBatch = await req('POST', '/api/telemetry/override', {
    cookie: adminCookie,
    token,
    epoch: 3,
    body: {
      readings: p0Timestamps.map((timestamp) => ({
        bridge_id: bridge,
        sensor_id: sensor,
        sample_timestamp_ms: timestamp,
        value: 4300,
        unit: 'kN',
        priority: 0,
      })),
    },
  });
  assert.equal(urgentBatch.status, 200);
  assert.ok(urgentBatch.body.results.every((row: any) => row.result === 'flushed'));

  const midFlush = (await req('GET', '/api/mesh/status', { cookie: adminCookie })).body;
  assert.equal(midFlush.queue_depth, 1200);
  assert.equal(midFlush.counters.duplicates - before.duplicates, 250);
  assert.equal(midFlush.counters.received - before.received, 1280);
  assert.equal(midFlush.counters.flushed - before.flushed, 80);

  const flushed = await req('POST', '/api/admin/mesh/flush', { cookie: adminCookie });
  assert.equal(flushed.status, 200);
  assert.equal(flushed.body.flushed.flushed, 1200);
  assert.equal(flushed.body.flushed.remaining, 0);

  const after = (await req('GET', '/api/mesh/status', { cookie: adminCookie })).body;
  assert.equal(after.counters.received - before.received, 1280);
  assert.equal(after.counters.flushed - before.flushed, 1280);
  assert.equal(after.counters.duplicates - before.duplicates, 250);
  assert.equal(countInRange() - baselineTelemetry, 1280);
  assert.equal(distinctInRange(), 1280);
});

test.after(() => {
  server.close();
  server.closeAllConnections?.();
  db.close();
  rmSync(WORK_DIR, { recursive: true, force: true });
});
