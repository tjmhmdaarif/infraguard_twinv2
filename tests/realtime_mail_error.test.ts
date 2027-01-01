import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORK_DIR = mkdtempSync(path.join(tmpdir(), 'infraguard-realtime-mail-'));
process.env.NODE_ENV = 'production';
process.env.RENDER_DISK_PATH = WORK_DIR;
process.env.ADMIN_EMAILS = 'admin@example.com';
process.env.VAULT_MASTER_KEY = Buffer.alloc(32, 8).toString('base64');
process.env.DEVICE_JWT_SECRET = 'test-device-jwt_secret_0123456789';
process.env.FEATURE_FLAGS = JSON.stringify({
  vault_rbac: true,
  multi_llm_router: true,
  multi_node_failover: true,
  elephant_goldfish_ml: true,
});
process.env.OLLAMA_URL = 'http://127.0.0.1:1';
process.env.ML_SERVICE_DISABLED = '1';
process.env.ENABLE_SHARED_DEMO_SEND = 'true';
process.env.SMTP_HOST = '127.0.0.1';
process.env.SMTP_USER = 'brevo-login@example.com';
process.env.SMTP_PASS = 'test-only-placeholder';
process.env.MAIL_FROM = 'mhmdaarif005@gmail.com';
process.env.SMTP_SECURE = 'false';

const port = await new Promise<number>((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const address = probe.address() as { port: number };
    probe.close(() => resolve(address.port));
  });
});
process.env.SMTP_PORT = String(port);

const { createApp } = await import('../server.ts');
const { db } = await import('../server/db.ts');
const app = await createApp();
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});

test('real-time alert response includes the exact SMTP mailer error', async () => {
  try {
    const address = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${address.port}/api/notifications/send-realtime-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: 'handler@example.com' }),
    });
    const body = await response.json() as { ok: boolean; error?: string; logs?: Array<{ channel: string; status: string; error_message?: string | null }> };
    const failedEmail = body.logs?.find((log) => log.channel === 'EMAIL' && log.status === 'FAILED');
    assert.equal(body.ok, false);
    assert.ok(failedEmail?.error_message);
    assert.equal(body.error, failedEmail.error_message);
    assert.match(body.error || '', /ECONNREFUSED/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(WORK_DIR, { recursive: true, force: true });
  }
});
