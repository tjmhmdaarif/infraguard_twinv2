import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORK_DIR = mkdtempSync(path.join(tmpdir(), 'infraguard-platform-'));
process.env.NODE_ENV = 'production';
process.env.RENDER_DISK_PATH = WORK_DIR;
process.env.ADMIN_EMAILS = 'admin@example.com,operator@example.com';
process.env.VAULT_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.FEATURE_FLAGS = JSON.stringify({
  vault_rbac: true,
  multi_llm_router: true,
  multi_node_failover: true,
  elephant_goldfish_ml: true,
});
process.env.OLLAMA_URL = 'http://127.0.0.1:1';
process.env.LLM_TIMEOUT_MS = '300';

const { createApp } = await import('../server.ts');
const { db, upsertEmailUser } = await import('../server/db.ts');
const { createSessionForUser } = await import('../server/emailOtp.ts');
const { routeLLM, deterministicDigest } = await import('../server/platform/llm.ts');
const { publishEvent } = await import('../server/platform/pubsub.ts');

const app = await createApp();
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve, reject) => {
  server.once('listening', () => resolve());
  server.once('error', reject);
});
const base = `http://127.0.0.1:${String((server.address() as { port: number }).port)}`;

function cookieFor(email: string, role?: string): string {
  const user = upsertEmailUser(email);
  if (role) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, user.id);
  const { token } = createSessionForUser(user);
  return `ig_session=${token}`;
}

const adminCookie = cookieFor('admin@example.com', 'ADMIN');
const operatorCookie = cookieFor('operator@example.com', 'OPERATOR');
const viewerCookie = cookieFor('viewer@example.com', 'VIEWER');

async function req(
  method: string,
  pathname: string,
  options: { cookie?: string; body?: unknown } = {}
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.cookie ? { Cookie: options.cookie } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function sseEvent(
  predicate: (event: string, data: any) => boolean
): Promise<{ event: string; data: any }> {
  const res = await fetch(`${base}/api/stream`);
  assert.equal(res.status, 200);
  assert.ok(res.body);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + 5000;
  try {
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        const event = chunk.match(/^event: (.+)$/m)?.[1];
        const data = chunk.match(/^data: (.+)$/m)?.[1];
        if (!event || !data) continue;
        const parsed = JSON.parse(data);
        if (predicate(event, parsed)) {
          await reader.cancel().catch(() => {});
          return { event, data: parsed };
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  throw new Error('Timed out waiting for SSE event');
}

test('Phase 1: existing health/bootstrap stay intact', async () => {
  const health = await req('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  const bootstrap = await req('GET', '/api/bootstrap?source_mode=ALL');
  assert.equal(bootstrap.status, 200);
  assert.ok(Array.isArray(bootstrap.body.readings));
  assert.ok(Array.isArray(bootstrap.body.alerts));
});

test('Phase 1: RBAC matrix blocks non-admins from /api/admin/*', async () => {
  const noAuth = await req('GET', '/api/admin/vault');
  assert.equal(noAuth.status, 401);

  const viewer = await req('GET', '/api/admin/vault', { cookie: viewerCookie });
  assert.equal(viewer.status, 403);

  const operator = await req('GET', '/api/admin/audit', { cookie: operatorCookie });
  assert.equal(operator.status, 403);

  const admin = await req('GET', '/api/admin/vault', { cookie: adminCookie });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.count, 0);
  assert.deepEqual(admin.body.entries, []);

  const me = await req('GET', '/api/auth/me', { cookie: adminCookie });
  assert.equal(me.body.user.role, 'ADMIN');
});

test('Phase 1: vault encrypts at rest and only exposes masked entries', async () => {
  const secret = 'sk-test-9f2a';
  const created = await req('POST', '/api/admin/vault', {
    cookie: adminCookie,
    body: { service: 'llm', account: 'primary', secret, note: 'phase 1 test' },
  });
  assert.equal(created.status, 201);
  assert.ok(created.body.hint.endsWith('9f2a'));
  assert.ok(!JSON.stringify(created.body).includes(secret));

  const listed = await req('GET', '/api/admin/vault', { cookie: adminCookie });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.count, 1);
  assert.ok(!JSON.stringify(listed.body).includes(secret));
  assert.equal(listed.body.entries[0].service, 'llm');

  const row = db.prepare('SELECT * FROM vault_secrets WHERE account = ?').get('primary') as any;
  assert.ok(row);
  assert.ok(!JSON.stringify(row).includes(secret));
  assert.ok(row.ciphertext_b64.length > 0);
  assert.ok(row.iv_b64.length > 0);
  assert.ok(row.tag_b64.length > 0);

  // Internal-only decryption used by the LLM router / mailer.
  const { getSecret } = await import('../server/platform/vault.ts');
  assert.equal(getSecret('llm', 'primary'), secret);
  assert.equal(getSecret('llm', 'missing'), null);

  // Overwriting the same service/account updates in place (no duplicate row).
  const updated = await req('POST', '/api/admin/vault', {
    cookie: adminCookie,
    body: { service: 'llm', account: 'primary', secret: 'sk-replaced-1111' },
  });
  assert.equal(updated.status, 201);
  assert.equal((await req('GET', '/api/admin/vault', { cookie: adminCookie })).body.count, 1);
  assert.equal(getSecret('llm', 'primary'), 'sk-replaced-1111');

  // Tampered ciphertext must fail closed (null), never throw or leak.
  const tamper = await req('POST', '/api/admin/vault', {
    cookie: adminCookie,
    body: { service: 'llm', account: 'anthropic', secret: 'sk-ant-tamper' },
  });
  assert.equal(tamper.status, 201);
  db.prepare('UPDATE vault_secrets SET ciphertext_b64 = ? WHERE account = ?').run(
    Buffer.from('tampered-ciphertext').toString('base64'),
    'anthropic'
  );
  assert.equal(getSecret('llm', 'anthropic'), null);

  const removed = await req('DELETE', `/api/admin/vault/${tamper.body.id}`, { cookie: adminCookie });
  assert.equal(removed.status, 200);
  assert.equal((await req('GET', '/api/admin/vault', { cookie: adminCookie })).body.count, 1);
});

test('Phase 1: LLM falls back deterministically on malformed output and outages', async () => {
  const fake = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: { content: 'this is definitely not json' } }));
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const fakePort = (fake.address() as { port: number }).port;
  process.env.OLLAMA_URL = `http://127.0.0.1:${fakePort}`;

  const malformed = await routeLLM({
    bridge_id: 'BRG-GODAVARI-01',
    zone_id: 'Z4-PYLON-WEST',
    sensor_id: 'SEN-07',
    metric: 'cable_tension',
    value: 4300,
    unit: 'kN',
    severity: 'CRITICAL',
    source_mode: 'HARDWARE_MQTT',
  });
  assert.equal(malformed.fallback, true);
  assert.equal(malformed.provider, 'deterministic');
  assert.match(malformed.reason || '', /No JSON object found|invalid_schema/);
  assert.equal(malformed.digest.human_required, true);
  assert.ok(malformed.digest.recommended_actions.length > 0);

  // Unreachable provider after resetting the probe cache.
  process.env.OLLAMA_URL = 'http://127.0.0.1:1';
  const { __resetOllamaProbeForTests } = await import('../server/platform/llm.ts');
  __resetOllamaProbeForTests();
  const outage = await routeLLM({
    bridge_id: 'BRG-GODAVARI-01',
    zone_id: 'Z1-DECK-NORTH',
    sensor_id: 'SEN-01',
    metric: 'temperature',
    value: 999,
    unit: '°C',
    severity: 'WARNING',
    source_mode: 'HARDWARE_MQTT',
  });
  assert.equal(outage.fallback, true);
  assert.match(outage.reason || '', /unreachable/);

  // Deterministic engine itself is sub-millisecond.
  const tickStart = performance.now();
  deterministicDigest({
    bridge_id: 'BRG-GODAVARI-01',
    zone_id: 'Z1-DECK-NORTH',
    sensor_id: 'SEN-01',
    metric: 'temperature',
    value: 41,
    unit: '°C',
    severity: 'WARNING',
    source_mode: 'SIMULATION',
  });
  const tickMs = performance.now() - tickStart;
  assert.ok(tickMs < 1, `deterministic digest took ${tickMs.toFixed(3)}ms`);

  await new Promise<void>((resolve) => fake.close(() => resolve()));
});

test('Phase 1: feature flags toggle live without restart and are audited', async () => {
  const off = await req('PUT', '/api/admin/flags', {
    cookie: adminCookie,
    body: { flags: { multi_llm_router: false } },
  });
  assert.equal(off.status, 200);
  assert.equal(off.body.flags.multi_llm_router, false);

  const started = performance.now();
  const result = await routeLLM({
    bridge_id: 'BRG-GODAVARI-01',
    zone_id: 'Z3-MIDSPAN',
    sensor_id: 'SEN-05',
    metric: 'accel_y',
    value: 2.5,
    unit: 'm/s²',
    severity: 'WARNING',
    source_mode: 'SIMULATION',
  });
  const elapsed = performance.now() - started;
  assert.equal(result.fallback, true);
  assert.equal(result.reason, 'feature_flag_off');
  assert.ok(elapsed < 50, `flag-off fallback took ${elapsed.toFixed(1)}ms`);

  const audit = await req('GET', '/api/admin/audit?limit=20', { cookie: adminCookie });
  assert.equal(audit.status, 200);
  assert.ok(audit.body.entries.some((e: any) => e.action === 'flags.update'));

  const on = await req('PUT', '/api/admin/flags', {
    cookie: adminCookie,
    body: { flags: { multi_llm_router: true } },
  });
  assert.equal(on.status, 200);
  assert.equal(on.body.flags.multi_llm_router, true);
});

test('Phase 3: real-data auxiliary inference is disabled by default and requires admin', async () => {
  const flags = await req('GET', '/api/admin/flags', { cookie: adminCookie });
  assert.equal(flags.status, 200);
  assert.equal(flags.body.flags.real_data_aux_models, false);

  const disabled = await req('POST', '/api/auxiliary-ml/network', {
    cookie: adminCookie,
    body: { features: [Array(19).fill(0)] },
  });
  assert.equal(disabled.status, 503);
  assert.equal(disabled.body.error, 'auxiliary_models_disabled');

  const unauthenticated = await req('POST', '/api/auxiliary-ml/network', {
    body: { features: [Array(19).fill(0)] },
  });
  assert.equal(unauthenticated.status, 401);
  const unauthStatus = await req('GET', '/api/admin/auxiliary-ml/status');
  assert.equal(unauthStatus.status, 401);
  process.env.AUXILIARY_ML_URL = 'https://ml.example.invalid';
  const untrustedRemote = await req('GET', '/api/admin/auxiliary-ml/status', { cookie: adminCookie });
  assert.equal(untrustedRemote.status, 200);
  assert.equal(untrustedRemote.body.configured, false);
  process.env.AUXILIARY_ML_TOKEN = 'test-only-token';
  process.env.AUXILIARY_ML_URL = 'http://ml.example.invalid';
  const insecureRemote = await req('GET', '/api/admin/auxiliary-ml/status', { cookie: adminCookie });
  assert.equal(insecureRemote.body.configured, false);
  process.env.AUXILIARY_ML_URL = '';
  process.env.AUXILIARY_ML_TOKEN = '';
});

test('Phase 3: enabled auxiliary inference proxies bounded input and returns upstream output', async () => {
  const fake = createServer((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => { body += chunk; });
    incoming.on('end', () => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ ok: true, url: incoming.url, results: [{ accepted: true, input: JSON.parse(body) }] }));
    });
  });
  fake.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    fake.once('listening', resolve);
    fake.once('error', reject);
  });
  const port = (fake.address() as { port: number }).port;
  process.env.AUXILIARY_ML_URL = `http://127.0.0.1:${port}`;
  await req('PUT', '/api/admin/flags', {
    cookie: adminCookie,
    body: { flags: { real_data_aux_models: true } },
  });

  const response = await req('POST', '/api/auxiliary-ml/network', {
    cookie: adminCookie,
    body: { features: [Array(19).fill(0)] },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.url, '/v1/network');
  assert.equal(response.body.results.length, 1);
  assert.equal(response.body.results[0].input.features.length, 1);

  const invalidModel = await req('POST', '/api/auxiliary-ml/z24', {
    cookie: adminCookie,
    body: { features: [Array(513).fill(0)] },
  });
  assert.equal(invalidModel.status, 404);
  const invalidShape = await req('POST', '/api/auxiliary-ml/network', {
    cookie: adminCookie,
    body: { features: [Array(18).fill(0)] },
  });
  assert.equal(invalidShape.status, 400);
  const oversized = await req('POST', '/api/auxiliary-ml/network', {
    cookie: adminCookie,
    body: { features: Array(33).fill(Array(19).fill(0)) },
  });
  assert.equal(oversized.status, 400);

  process.env.AUXILIARY_ML_URL = '';
  await req('PUT', '/api/admin/flags', {
    cookie: adminCookie,
    body: { flags: { real_data_aux_models: false } },
  });
  await new Promise<void>((resolve) => fake.close(() => resolve()));
});

test('Phase 1: pub/sub delivers events to live SSE clients', async () => {
  const waiting = sseEvent((event) => event === 'platform.test');
  await new Promise((resolve) => setTimeout(resolve, 150));
  publishEvent('platform.test', { hello: 'world', ts: Date.now() });
  const received = await waiting;
  assert.equal(received.event, 'platform.test');
  assert.equal(received.data.hello, 'world');
});

test('Phase 1: alert acknowledgment requires an authenticated session', async () => {
  const anonymous = await req('POST', '/api/alerts/acknowledge', {
    body: { alert_id: 'ALT-VERIFY-BOGUS', acknowledged_by: 'anon', action_taken: 'none' },
  });
  assert.equal(anonymous.status, 401);

  const authenticated = await req('POST', '/api/alerts/acknowledge', {
    cookie: adminCookie,
    body: { alert_id: 'ALT-VERIFY-BOGUS', acknowledged_by: 'tester', action_taken: 'none' },
  });
  assert.equal(authenticated.status, 404);
  assert.equal(authenticated.body.error, 'Alert not found');
});

test.after(() => {
  server.close();
  server.closeAllConnections?.();
  db.close();
  rmSync(WORK_DIR, { recursive: true, force: true });
});
