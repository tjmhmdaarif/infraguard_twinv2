import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';

const REPO = process.cwd();
const WORK_DIR = mkdtempSync(path.join(tmpdir(), 'ig-restart-'));
const CHILD = path.join(WORK_DIR, 'child.mts');

const CHILD_SOURCE = `
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const repo = process.env.IG_REPO_ROOT;
const port = Number(process.env.IG_PORT);
const mode = process.env.IG_MODE;
const resultFile = process.env.IG_RESULT_FILE;

const { createApp } = await import(pathToFileURL(path.join(repo, 'server.ts')).href);
const { db, upsertEmailUser } = await import(pathToFileURL(path.join(repo, 'server/db.ts')).href);
const { createSessionForUser } = await import(pathToFileURL(path.join(repo, 'server/emailOtp.ts')).href);
const { signDeviceToken } = await import(pathToFileURL(path.join(repo, 'server/platform/mesh.ts')).href);

const app = await createApp();
const server = app.listen(port, '127.0.0.1');
await new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});

const admin = upsertEmailUser('admin@example.com');
db.prepare("UPDATE users SET role = 'ADMIN' WHERE id = ?").run(admin.id);
const adminCookie = createSessionForUser(admin).token;

const base = 'http://127.0.0.1:' + port;

if (mode === 'seed') {
  const token = signDeviceToken({ sub: 'NODE-Z4-PYLON', epoch: 1 });
  for (let index = 0; index < 10; index += 1) {
    const response = await fetch(base + '/api/telemetry/override', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'X-Epoch-Id': '1',
      },
      body: JSON.stringify({
        bridge_id: 'BRG-GODAVARI-01',
        sensor_id: 'SEN-07',
        sample_timestamp_ms: Date.now() - 100000 + index,
        value: 4000 + index,
        unit: 'kN',
        priority: 0,
      }),
    });
    if (!response.ok) throw new Error('seed override failed: ' + response.status);
  }
}

const count = (table) => Number(db.prepare('SELECT COUNT(*) AS n FROM "' + table + '"').get().n);
const mesh = await (await fetch(base + '/api/mesh/status', {
  headers: { Cookie: 'ig_session=' + adminCookie },
})).json();
const durable = await (await fetch(base + '/api/storage/durable')).json();

writeFileSync(resultFile, JSON.stringify({
  telemetry: count('telemetry_readings'),
  alerts: count('alerts'),
  acknowledgments: count('acknowledgments'),
  notifications: count('notification_logs'),
  counters: mesh.counters,
  queue_depth: mesh.queue_depth,
  current_epoch: mesh.current_epoch,
  durable: {
    configured: durable.configured,
    history_count: durable.history_count,
    row_count: durable.last_snapshot ? durable.last_snapshot.row_count : null,
  },
}, null, 2));

server.close();
db.close();
process.exit(0);
`;

writeFileSync(CHILD, CHILD_SOURCE);

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function run(mode: string, port: number, resultFile: string, auxPort: number): Promise<any> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', CHILD],
      {
        cwd: REPO,
        env: {
          ...process.env,
          IG_REPO_ROOT: REPO,
          IG_PORT: String(port),
          IG_MODE: mode,
          IG_RESULT_FILE: resultFile,
          RENDER_DISK_PATH: WORK_DIR,
          DEVICE_JWT_SECRET: 'test-device-jwt_secret_0123456789',
          NODE_ENV: 'production',
          AUXILIARY_ML_LOCAL_PORT: String(auxPort),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('restart child timed out\n' + stderr));
    }, 30000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error('child exited with ' + code + '\n' + stderr));
      else resolve();
    });
  });
  return JSON.parse(readFileSync(resultFile, 'utf8'));
}

test('restart persistence: telemetry, alerts, counters and durable metadata survive restarts', async () => {
  const port = await freePort();
  const resultFile = path.join(WORK_DIR, 'result.json');
  const auxPort = 8300 + port % 100;

  const seed = await run('seed', port, resultFile, auxPort);
  const first = await run('probe', port + 1, resultFile, auxPort + 1);
  const second = await run('probe', port + 2, resultFile, auxPort + 2);

  assert.equal(first.telemetry, seed.telemetry);
  assert.equal(second.telemetry, seed.telemetry);
  assert.equal(first.alerts, second.alerts);
  assert.equal(first.acknowledgments, second.acknowledgments);
  assert.equal(first.notifications, second.notifications);
  assert.deepEqual(first.counters, second.counters);
  assert.equal(first.queue_depth, second.queue_depth);
  assert.equal(first.current_epoch, second.current_epoch);

  if (first.durable.configured && first.durable.history_count > 0) {
    assert.equal(first.durable.row_count, second.durable.row_count);
    assert.equal(first.durable.row_count, first.telemetry + first.alerts + first.acknowledgments + first.notifications);
  }
});

test.after(() => {
  rmSync(WORK_DIR, { recursive: true, force: true });
});