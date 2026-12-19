import type { Request } from 'express';
import { countActiveEmailSessions, revokeAllEmailSessions } from './db.ts';
import { getSessionTokenFromRequest, getUserFromSessionToken } from './emailOtp.ts';
import { isDemoSendEnabled, isSharedMailerConfigured } from './mailer.ts';

export interface NotificationGuardStatus {
  rollback_active: boolean;
  env_rollback: boolean;
  runtime_rollback: boolean;
  active_sessions_count: number;
  shared_smtp_ready: boolean;
  demo_send_enabled: boolean;
  last_revoked_at: string | null;
}

export interface NotificationDispatchAccessResult {
  allowed: boolean;
  auth_method: 'rollback_bypass' | 'dry_run' | 'email_session' | 'shared_demo' | 'none';
  actor_email: string | null;
  error?: string;
}

let runtimeRollbackOverride: boolean | null = null;
let lastRevokedAt: string | null = null;

export function isEnvRollbackEnabled(): boolean {
  return (process.env.NOTIFICATION_AUTH_ROLLBACK || '').trim().toLowerCase() === 'true';
}

export function isNotificationAuthRolledBack(): boolean {
  if (runtimeRollbackOverride !== null) return runtimeRollbackOverride;
  return isEnvRollbackEnabled();
}

export function setNotificationAuthRollback(rollback: boolean): NotificationGuardStatus {
  runtimeRollbackOverride = Boolean(rollback);
  return getNotificationGuardStatus();
}

export function revokeAllNotificationSessions(): {
  revoked_sessions: number;
  status: NotificationGuardStatus;
} {
  const revoked_sessions = revokeAllEmailSessions();
  lastRevokedAt = new Date().toISOString();
  return {
    revoked_sessions,
    status: getNotificationGuardStatus(),
  };
}

export function getNotificationGuardStatus(): NotificationGuardStatus {
  const envRollback = isEnvRollbackEnabled();
  return {
    rollback_active: isNotificationAuthRolledBack(),
    env_rollback: envRollback,
    runtime_rollback: runtimeRollbackOverride ?? false,
    active_sessions_count: countActiveEmailSessions(),
    shared_smtp_ready: isSharedMailerConfigured(),
    demo_send_enabled: isDemoSendEnabled() && isSharedMailerConfigured(),
    last_revoked_at: lastRevokedAt,
  };
}

function extractHost(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return null;
  }
}

export function isSameOriginRequest(req: {
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') return false;

  const rawOrigin = String(req.headers.origin || '').trim();
  const rawReferer = String(req.headers.referer || '').trim();
  const sourceHeader = rawOrigin || rawReferer;
  if (!sourceHeader) return true;

  const sourceHost = extractHost(sourceHeader);
  if (!sourceHost) return false;

  const allowedHosts = new Set<string>();
  const addHost = (value: string | string[] | undefined) => {
    const first = String(Array.isArray(value) ? value[0] : value || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (first) allowedHosts.add(first);
  };
  addHost(req.headers['x-forwarded-host']);
  addHost(req.headers.host);
  for (const envUrl of [process.env.APP_URL, process.env.RENDER_EXTERNAL_URL]) {
    if (envUrl && envUrl !== 'MY_APP_URL') {
      const h = extractHost(envUrl);
      if (h) allowedHosts.add(h);
    }
  }
  return allowedHosts.has(sourceHost);
}

export async function verifyNotificationGuardAdminAccess(req: Request): Promise<{
  allowed: boolean;
  actor_email: string | null;
  error?: string;
}> {
  if (!isSameOriginRequest(req)) {
    return {
      allowed: false,
      actor_email: null,
      error: 'Cross-origin requests are not allowed for notification guard controls.',
    };
  }

  const sessionUser = getUserFromSessionToken(getSessionTokenFromRequest(req));
  if (sessionUser) {
    if (isSharedMailerConfigured() && !sessionUser.email_verified) {
      return {
        allowed: false,
        actor_email: null,
        error: 'Verify your email with a 6-digit code before managing the notification guard.',
      };
    }
    return { allowed: true, actor_email: sessionUser.email };
  }

  return {
    allowed: false,
    actor_email: null,
    error: 'Sign in with an email session before changing notification guard controls.',
  };
}

export async function verifyNotificationDispatchAccess(
  req: Request,
  options?: { isDryRun?: boolean }
): Promise<NotificationDispatchAccessResult> {
  if (isNotificationAuthRolledBack()) {
    return {
      allowed: true,
      auth_method: 'rollback_bypass',
      actor_email: null,
    };
  }

  if (options?.isDryRun) {
    return {
      allowed: true,
      auth_method: 'dry_run',
      actor_email: null,
    };
  }

  const sessionToken = getSessionTokenFromRequest(req);
  const sessionUser = getUserFromSessionToken(sessionToken);
  if (sessionUser) {
    if (!isSameOriginRequest(req)) {
      return {
        allowed: false,
        auth_method: 'none',
        actor_email: null,
        error: 'Cross-origin requests cannot use a browser email session to send live alerts.',
      };
    }
    if (isSharedMailerConfigured() && !sessionUser.email_verified) {
      return {
        allowed: false,
        auth_method: 'none',
        actor_email: null,
        error: 'Shared SMTP requires a verified 6-digit email code before sending live alerts.',
      };
    }
    return {
      allowed: true,
      auth_method: 'email_session',
      actor_email: sessionUser.email,
    };
  }

  if (isDemoSendEnabled() && isSharedMailerConfigured()) {
    return {
      allowed: true,
      auth_method: 'shared_demo',
      actor_email: null,
    };
  }

  return {
    allowed: false,
    auth_method: 'none',
    actor_email: null,
    error: isSharedMailerConfigured()
      ? 'Sign in with a 6-digit email verification code in Settings -> Connections before dispatching live email alerts.'
      : 'Sign in with any email address in Settings -> Connections before dispatching live email alerts (configure Shared SMTP for live delivery).',
  };
}
