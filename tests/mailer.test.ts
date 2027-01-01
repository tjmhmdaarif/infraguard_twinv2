import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import {
  smtpAttemptPlan,
  isNetworkSmtpError,
  sendSharedMailerMessage,
} from '../server/mailer.ts';

test('Gmail falls back between 465 and 587; other hosts do not', () => {
  assert.deepEqual(smtpAttemptPlan({ host: 'smtp.gmail.com', port: 465, secure: true }), [
    { port: 465, secure: true },
    { port: 587, secure: false },
  ]);
  assert.deepEqual(smtpAttemptPlan({ host: 'smtp.gmail.com', port: 587, secure: false }), [
    { port: 587, secure: false },
    { port: 465, secure: true },
  ]);
  assert.deepEqual(smtpAttemptPlan({ host: 'mail.example.edu', port: 587, secure: false }), [
    { port: 587, secure: false },
  ]);
});

test('network failures are retryable, authentication failures are not', () => {
  assert.equal(isNetworkSmtpError({ code: 'ETIMEDOUT' }), true);
  assert.equal(isNetworkSmtpError({ code: 'ECONNECTION' }), true);
  assert.equal(isNetworkSmtpError({ message: 'Connection timeout' }), true);
  assert.equal(isNetworkSmtpError({ code: 'EAUTH', message: 'Invalid login' }), false);
});

async function withEnv(vars: Record<string, string>, fn: () => Promise<void>) {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    process.env[k] = vars[k];
  }
  try {
    await fn();
  } finally {
    for (const k of Object.keys(vars)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('unreachable SMTP fails fast with the real error code, not a generic timeout', async () => {
  // Grab a free port, then close it, so the connection is refused.
  const port = await new Promise<number>((resolve) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const p = (srv.address() as { port: number }).port;
      srv.close(() => resolve(p));
    });
  });
  await withEnv(
    {
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(port),
      SMTP_SECURE: 'false',
      SMTP_USER: 'sender@example.com',
      SMTP_PASS: 'not-a-real-password',
      MAIL_FROM: 'sender@example.com',
    },
    async () => {
      const started = Date.now();
      const res = await sendSharedMailerMessage({
        to: 'handler@example.com',
        subject: 'test',
        html: '<p>x</p>',
        text: 'x',
      });
      assert.equal(res.ok, false);
      assert.match(res.error || '', new RegExp(`port ${port}`));
      assert.match(res.error || '', /ECONNREFUSED/);
      assert.equal(res.authError, undefined);
  assert.equal(res.retryable, true, 'network failure should be retryable');
      assert.ok(Date.now() - started < 25_000, "should fail fast with retries, not wait for a connection timeout");
    }
  );
});

test('Gmail defaults to port 587 with STARTTLS (same method as WindSense)', async () => {
  const { getMailerStatus } = await import('../server/mailer.ts');
  const saved = { ...process.env };
  try {
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_SECURE;
    process.env.SMTP_HOST = 'smtp.gmail.com';
    process.env.SMTP_USER = 'sender@gmail.com';
    process.env.SMTP_PASS = 'app-password-placeholder';
    const status = getMailerStatus();
    assert.equal(status.transport, 'smtp');
    assert.equal(status.host, 'smtp.gmail.com');
    assert.equal(status.port, 587);
    assert.equal(status.secure, false);
  } finally {
    process.env = saved;
  }
});

test('validation failures are not retryable', async () => {
  await withEnv(
    { SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587', SMTP_USER: 'sender@example.com', SMTP_PASS: 'not-a-real-password', MAIL_FROM: 'sender@example.com' },
    async () => {
      const res = await sendSharedMailerMessage({ to: 'not-an-email', subject: 'test', html: '<p>x</p>', text: 'x' });
      assert.equal(res.ok, false);
      assert.equal(res.retryable, false);
    }
  );
});

test('relay login name "apikey" is accepted when MAIL_FROM is a real address', async () => {
  const { getMailerStatus } = await import('../server/mailer.ts');
  const saved = { ...process.env };
  try {
    process.env.SMTP_HOST = 'smtp.sendgrid.net';
    process.env.SMTP_PORT = '2525';
    process.env.SMTP_USER = 'apikey';
    process.env.SMTP_PASS = 'key-placeholder';
    process.env.MAIL_FROM = 'alerts@example.com';
    const status = getMailerStatus();
    assert.equal(status.transport, 'smtp');
    assert.equal(status.port, 2525);
    assert.equal(status.from, 'alerts@example.com');
  } finally {
    process.env = saved;
  }
});

test('Brevo relay uses only port 2525 with STARTTLS', async () => {
  const { getMailerStatus } = await import('../server/mailer.ts');
  const saved = { ...process.env };
  try {
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PORT = '2525';
    process.env.SMTP_SECURE = 'true';
    process.env.SMTP_USER = 'brevo-login@example.com';
    process.env.SMTP_PASS = 'key-placeholder';
    process.env.MAIL_FROM = 'sender@example.com';
    const status = getMailerStatus();
    assert.equal(status.transport, 'smtp');
    assert.equal(status.port, 2525);
    assert.equal(status.secure, false);
    assert.deepEqual(smtpAttemptPlan({ host: status.host!, port: status.port!, secure: status.secure! }), [
      { port: 2525, secure: false },
    ]);
  } finally {
    process.env = saved;
  }
});
