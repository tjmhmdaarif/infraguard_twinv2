import crypto from 'crypto';
import {
  consumeEmailOtpChallenge,
  createEmailOtpChallenge,
  createEmailSession,
  deleteEmailOtpChallenge,
  deleteEmailSession,
  getEmailOtpChallenge,
  getSessionUserByToken,
  recordEmailOtpFailure,
  upsertEmailUser,
} from './db.ts';
import { isSharedMailerConfigured, sendSharedMailerMessage } from './mailer.ts';
import type { GoogleUserRecord } from '../src/types/infraguard.ts';

const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30_000;
const MAX_SENDS_PER_HOUR = 5;
const MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let processFallbackHmacSecret: string | null = null;

function getOtpHmacSecret(): string {
  const configured = process.env.OTP_HMAC_SECRET || process.env.ACK_SIGNING_SECRET;
  if (configured && configured.trim()) return configured.trim();
  if (!processFallbackHmacSecret) {
    processFallbackHmacSecret = crypto.randomBytes(32).toString('hex');
  }
  return processFallbackHmacSecret;
}

function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export function isValidSignInEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email));
}

function hashCode(code: string): string {
  return crypto.createHmac('sha256', getOtpHmacSecret()).update(code).digest('hex');
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function generateCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export interface SimpleEmailSignInResult {
  ok: boolean;
  user?: GoogleUserRecord;
  error?: string;
}

/**
 * Simple 1-step email sign-in supporting every email domain (@gmail.com,
 * @outlook.com, @yahoo.com, corporate domains, etc.) without requiring
 * external OAuth test-user allowlists or mandatory SMTP configuration.
 */
export function signInWithSimpleEmail(rawEmail: string): SimpleEmailSignInResult {
  const email = normalizeEmail(rawEmail);
  if (!isValidSignInEmail(email)) {
    return { ok: false, error: 'Enter a valid email address.' };
  }
  const user = upsertEmailUser(email, { verified: false });
  return { ok: true, user };
}

export interface OtpSendResult {
  ok: boolean;
  error?: string;
  retryAfterSeconds?: number;
}

export async function sendEmailOtp(rawEmail: string): Promise<OtpSendResult> {
  const email = normalizeEmail(rawEmail);
  if (!isValidSignInEmail(email)) {
    return { ok: false, error: 'Enter a valid email address.' };
  }
  if (!isSharedMailerConfigured()) {
    return {
      ok: false,
      error: 'Email verification codes require Shared SMTP. Use Quick Email Sign-In instead.',
    };
  }

  const now = Date.now();
  const existing = getEmailOtpChallenge(email);
  if (existing) {
    const sentAt = Date.parse(existing.sent_at);
    if (Number.isFinite(sentAt) && now - sentAt < RESEND_COOLDOWN_MS) {
      return {
        ok: false,
        error: 'Please wait before requesting another code.',
        retryAfterSeconds: Math.ceil((RESEND_COOLDOWN_MS - (now - sentAt)) / 1000),
      };
    }

    const windowStart = Date.parse(existing.send_window_start);
    const inWindow = Number.isFinite(windowStart) && now - windowStart < 3_600_000;
    const sends = inWindow ? existing.send_count : 0;
    if (sends >= MAX_SENDS_PER_HOUR) {
      return { ok: false, error: 'Too many codes requested. Try again later.' };
    }
  }

  const code = generateCode();
  const codeHash = hashCode(code);
  const sentAt = new Date(now).toISOString();
  const expiresAt = new Date(now + OTP_TTL_MS).toISOString();
  const windowStart =
    existing &&
    Number.isFinite(Date.parse(existing.send_window_start)) &&
    now - Date.parse(existing.send_window_start) < 3_600_000
      ? existing.send_window_start
      : sentAt;
  const sendCount =
    existing && now - Date.parse(windowStart) < 3_600_000 ? existing.send_count + 1 : 1;

  createEmailOtpChallenge(email, codeHash, expiresAt, sentAt, sendCount, windowStart);

  if (process.env.NODE_ENV !== 'production' && process.env.MAIL_OTP_MOCK === 'true') {
    console.log(`[email-otp] dev code for ${email}: ${code}`);
    return { ok: true };
  }

  const subject = 'InfraGuard email sign-in code';
  const text = `Your InfraGuard sign-in code is ${code}.\n\nIt expires in 5 minutes. Do not share this code with anyone.`;
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;"><h2 style="margin:0 0 8px;font-size:18px;">InfraGuard sign-in</h2><p style="color:#475569;font-size:14px;">Use this code to continue. It expires in 5 minutes.</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;margin:20px 0;color:#0f172a;">${code}</div><p style="color:#64748b;font-size:12px;">If you did not request this, you can ignore this email.</p></div>`;

  const result = await sendSharedMailerMessage({ to: email, subject, html, text });
  if (!result.ok) {
    deleteEmailOtpChallenge(email);
    return { ok: false, error: result.error || 'Could not send the sign-in code.' };
  }
  return { ok: true };
}

export interface OtpVerifyResult {
  ok: boolean;
  user?: GoogleUserRecord;
  error?: string;
}

export function verifyEmailOtp(rawEmail: string, rawCode: string): OtpVerifyResult {
  const email = normalizeEmail(rawEmail);
  const code = String(rawCode || '').trim();
  if (!isValidSignInEmail(email) || !/^\d{6}$/.test(code)) {
    return { ok: false, error: 'Enter the 6-digit code.' };
  }

  const challenge = getEmailOtpChallenge(email);
  if (!challenge) {
    return { ok: false, error: 'Code request not found. Request a new code.' };
  }
  if (challenge.consumed_at) {
    return { ok: false, error: 'This code has already been used. Request a new one.' };
  }
  if (Date.parse(challenge.expires_at) <= Date.now()) {
    deleteEmailOtpChallenge(email);
    return { ok: false, error: 'This code has expired. Request a new one.' };
  }

  if (challenge.attempts >= MAX_ATTEMPTS) {
    return { ok: false, error: 'Too many incorrect attempts. Request a new code.' };
  }

  const codeHash = hashCode(code);
  const expectedBuf = Buffer.from(challenge.code_hash, 'utf-8');
  const actualBuf = Buffer.from(codeHash, 'utf-8');
  const matches =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!matches) {
    recordEmailOtpFailure(email);
    const remaining = Math.max(0, MAX_ATTEMPTS - (challenge.attempts + 1));
    return {
      ok: false,
      error:
        remaining > 0
          ? 'Incorrect code.'
          : 'Too many incorrect attempts. Request a new code.',
    };
  }

  consumeEmailOtpChallenge(email);
  const user = upsertEmailUser(email);
  return { ok: true, user };
}

export function createSessionForUser(user: GoogleUserRecord): {
  token: string;
  expiresAt: string;
} {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  createEmailSession(user.id, tokenHash, now.toISOString(), expiresAt.toISOString());
  return { token, expiresAt: expiresAt.toISOString() };
}

export function getUserFromSessionToken(
  token: string | null | undefined
): GoogleUserRecord | null {
  if (!token) return null;
  return getSessionUserByToken(hashToken(token));
}

export function destroySession(token: string | null | undefined): void {
  if (!token) return;
  deleteEmailSession(hashToken(token));
}

export function getSessionTokenFromRequest(req: {
  headers: Record<string, any>;
}): string | null {
  const cookieHeader = req.headers?.cookie;
  if (!cookieHeader) return null;
  for (const part of String(cookieHeader).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (name === 'ig_session') {
      const value = part.slice(index + 1).trim();
      if (!value) return null;
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

export function sessionCookie(token: string, secure: boolean): string {
  const attrs = secure ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  return `ig_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${Math.floor(
    SESSION_TTL_MS / 1000
  )}; ${attrs}`;
}

export function clearedSessionCookie(secure: boolean): string {
  const attrs = secure ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  return `ig_session=; HttpOnly; Path=/; Max-Age=0; ${attrs}`;
}