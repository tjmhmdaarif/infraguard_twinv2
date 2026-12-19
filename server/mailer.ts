import nodemailer, { type Transporter } from 'nodemailer';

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
  const port = Number.parseInt(process.env.SMTP_PORT || (host.includes('smtp.gmail.com') ? '465' : '587'), 10);
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  const from = (process.env.MAIL_FROM || user).trim();
  const fromName = (process.env.MAIL_FROM_NAME || SERVICE_NAME).trim() || SERVICE_NAME;
  const replyTo = (process.env.MAIL_REPLY_TO || from).trim();

  if (!user || !pass || !EMAIL_RE.test(user) || !EMAIL_RE.test(from)) return null;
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
    logger: false,
    debug: false,
  } as any);
}

export function isSharedMailerConfigured(): boolean {
  return readSharedMailerConfig() !== null;
}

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
}

export interface MailerSendResult {
  ok: boolean;
  transport: 'smtp';
  messageId?: string;
  error?: string;
  authError?: boolean;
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

  const transporter = createTransport(config);
  try {
    const info = await transporter.sendMail({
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
    });

    return {
      ok: true,
      transport: 'smtp',
      messageId: String(info.messageId || ''),
    };
  } catch (err: any) {
    const responseCode = Number(err?.responseCode || err?.statusCode || 0);
    const code = String(err?.code || '');
    const authError =
      responseCode === 535 ||
      responseCode === 534 ||
      code === 'EAUTH' ||
      code === 'EHOSTUNREACH_AUTH' ||
      /invalid (username|password|credential)/i.test(String(err?.message || ''));

    return {
      ok: false,
      transport: 'smtp',
      error: authError
        ? 'SMTP authentication failed. Check SMTP_USER and SMTP_PASS (use a Google App Password, not your normal password).'
        : String(err?.message || 'SMTP delivery failed').slice(0, 500),
      authError,
    };
  } finally {
    try {
      await transporter.close();
    } catch {
      // Closing a short-lived transport is best-effort.
    }
  }
}

export function isDemoSendEnabled(): boolean {
  return (process.env.ENABLE_SHARED_DEMO_SEND || '').toLowerCase() === 'true';
}