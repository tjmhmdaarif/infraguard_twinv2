import nodemailer, { type Transporter } from 'nodemailer';
import { validateAttachments, type MailAttachment } from './attachments.ts';

const SERVICE_NAME = 'InfraGuard-Hermes-Bridge-Dispatcher';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface SharedMailerConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  fromName: string;
  replyTo: string;
}

export interface MailerStatus {
  transport: 'smtp' | 'unset';
  from: string | null;
  fromName: string | null;
  host: string | null;
  port: number | null;
  secure: boolean | null;
}

function readSharedMailerConfig(): SharedMailerConfig | null {
  const host = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
  // Same method as the WindSense project: Gmail on 587 with STARTTLS.
  const port = Number.parseInt(process.env.SMTP_PORT || '587', 10);
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  const from = (process.env.MAIL_FROM || user).trim();
  const fromName = (process.env.MAIL_FROM_NAME || SERVICE_NAME).trim() || SERVICE_NAME;
  const replyTo = (process.env.MAIL_REPLY_TO || from).trim();

  // SMTP_USER may be a relay login name (SendGrid uses "apikey"), not only an address.
  // The sender (MAIL_FROM or SMTP_USER) must always be a real address.
  if (!user || !pass || !EMAIL_RE.test(from)) return null;
  if (!Number.isFinite(port) || port < 1 || port > 65535) return null;

  const secure = process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === 'true'
    : port === 465;

  return {
    host,
    port,
    secure,
    user,
    pass,
    from,
    fromName,
    replyTo: EMAIL_RE.test(replyTo) ? replyTo : from,
  };
}

function sanitizeHeaderValue(value: string): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function createTransport(config: SharedMailerConfig): Transporter {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    pool: false,
    maxConnections: 1,
    maxMessages: 50,
    tls: { rejectUnauthorized: true },
    connectionTimeout: 8_000,
    greetingTimeout: 8_000,
    socketTimeout: 30_000,
    logger: false,
    debug: false,
  } as any);
}

export function isSharedMailerConfigured(): boolean {
  return readSharedMailerConfig() !== null;
}

// Transient network failures (a dropped or stalled connection) are retried with a
// short backoff. Authentication and validation errors are never retried.
const NETWORK_RETRY_DELAYS_MS = [2000, 5000];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function getMailerStatus(): MailerStatus {
  const config = readSharedMailerConfig();
  if (!config) {
    return {
      transport: 'unset',
      from: null,
      fromName: null,
      host: null,
      port: null,
      secure: null,
    };
  }
  return {
    transport: 'smtp',
    from: config.from,
    fromName: config.fromName,
    host: config.host,
    port: config.port,
    secure: config.secure,
  };
}

export interface SharedMailerSendOptions {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  attachments?: MailAttachment[];
}

export interface MailerSendResult {
  ok: boolean;
  transport: 'smtp';
  messageId?: string;
  error?: string;
  authError?: boolean;
  /** True when every attempt failed with a transient network error (safe to retry). */
  retryable?: boolean;
}

// Gmail accepts SMTP on 465 (implicit TLS) and 587 (STARTTLS). When one port is
// unreachable from the host (a common cause of "Connection timeout" on cloud
// hosts), try the other. Authentication failures never trigger a retry.
export function smtpAttemptPlan(
  config: Pick<SharedMailerConfig, 'host' | 'port' | 'secure'>
): Array<{ port: number; secure: boolean }> {
  const primary = { port: config.port, secure: config.secure };
  if (!config.host.includes('smtp.gmail.com')) return [primary];
  if (config.port === 465) return [primary, { port: 587, secure: false }];
  if (config.port === 587) return [primary, { port: 465, secure: true }];
  return [primary];
}

const NETWORK_SMTP_CODES = new Set([
  'ETIMEDOUT',
  'ECONNECTION',
  'ESOCKET',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

export function isNetworkSmtpError(err: any): boolean {
  if (NETWORK_SMTP_CODES.has(String(err?.code || ''))) return true;
  return /timed? ?out|connection (closed|refused|reset)/i.test(String(err?.message || ''));
}

function isSmtpAuthError(err: any): boolean {
  const responseCode = Number(err?.responseCode || err?.statusCode || 0);
  const code = String(err?.code || '');
  return (
    responseCode === 535 ||
    responseCode === 534 ||
    code === 'EAUTH' ||
    code === 'EHOSTUNREACH_AUTH' ||
    /invalid (username|password|credential)/i.test(String(err?.message || ''))
  );
}

function describeSmtpAttempt(port: number, err: any): string {
  const code = String(err?.code || err?.responseCode || 'SMTP_ERROR');
  const message = String(err?.message || 'SMTP delivery failed').replace(/\s+/g, ' ').slice(0, 120);
  return `port ${port} ${code}: ${message}`;
}

export async function sendSharedMailerMessage(
  options: SharedMailerSendOptions
): Promise<MailerSendResult> {
  const config = readSharedMailerConfig();
  if (!config) {
    return {
      ok: false,
      transport: 'smtp',
      error: 'Shared SMTP mailer is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS.',
    };
  }

  const safeTo = sanitizeHeaderValue(options.to);
  if (!safeTo || !EMAIL_RE.test(safeTo)) {
    return {
      ok: false,
      transport: 'smtp',
      retryable: false,
      error: `Invalid recipient email address: ${safeTo || '(empty)'}`,
    };
  }

  const safeSubject = sanitizeHeaderValue(options.subject);
  if (!safeSubject) {
    return {
      ok: false,
      transport: 'smtp',
      error: 'Email subject is empty.',
    };
  }

  const attachmentCheck = validateAttachments(options.attachments || []);
  if (!attachmentCheck.ok) {
    return { ok: false, transport: 'smtp', error: attachmentCheck.error };
  }


  const mailOptions = {
    attachments: attachmentCheck.items.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: a.content,
    })),
    from: `"${sanitizeHeaderValue(config.fromName)}" <${config.from}>`,
    to: safeTo,
    subject: safeSubject,
    text: options.text,
    html: options.html,
    replyTo: sanitizeHeaderValue(options.replyTo || config.replyTo),
    headers: {
      'X-Infraguard-Service': SERVICE_NAME,
      'X-Infraguard-Transport': 'smtp',
    },
  };

  const failures: string[] = [];
  for (const attempt of smtpAttemptPlan(config)) {
    for (let tryIndex = 0; tryIndex <= NETWORK_RETRY_DELAYS_MS.length; tryIndex++) {
      const transporter = createTransport({ ...config, port: attempt.port, secure: attempt.secure });
      let retryable = false;
      try {
        const info = await transporter.sendMail(mailOptions);
        return {
          ok: true,
          transport: 'smtp',
          messageId: String(info.messageId || ''),
        };
      } catch (err: any) {
        if (isSmtpAuthError(err)) {
                  return {
                    ok: false,
                    transport: 'smtp',
                    retryable: false,
                    error:
                      'SMTP authentication failed. Check SMTP_USER and SMTP_PASS (use a Google App Password, not your normal password).',
                    authError: true,
                  };
                }
                failures.push(describeSmtpAttempt(attempt.port, err));
                if (!isNetworkSmtpError(err)) {
                  return {
                    ok: false,
                    transport: 'smtp',
                    retryable: false,
                    error: failures.join(' | ').slice(0, 500),
                  };
                }
        retryable = true;
      } finally {
        try {
          await transporter.close();
        } catch {
          // Closing a short-lived transport is best-effort.
        }
      }
      if (retryable && tryIndex < NETWORK_RETRY_DELAYS_MS.length) {
        await sleep(NETWORK_RETRY_DELAYS_MS[tryIndex]);
      }
    }
  }

  return {
      ok: false,
      transport: 'smtp',
      retryable: true,
      error: `Could not reach ${config.host} (${failures.join(' | ')}). Outbound SMTP may be blocked or unstable from this server.`.slice(0, 500),
    };
}

export function isDemoSendEnabled(): boolean {
  return (process.env.ENABLE_SHARED_DEMO_SEND || '').toLowerCase() === 'true';
}