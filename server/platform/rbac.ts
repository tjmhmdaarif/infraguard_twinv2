// RBAC: ADMIN / OPERATOR / VIEWER with httpOnly cookie sessions.
import { createHash } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../db.ts';
import { getSessionTokenFromRequest, getUserFromSessionToken } from '../emailOtp.ts';
import { getUserRole } from './store.ts';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      igUser?: AuthenticatedUser | null;
    }
  }
}

function attach(req: Request): AuthenticatedUser | null {
  const user = getUserFromSessionToken(getSessionTokenFromRequest(req));
  if (!user) return null;
  return { id: user.id, email: user.email, role: getUserRole(user.id) };
}

export function attachUser(req: Request, _res: Response, next: NextFunction): void {
  req.igUser = attach(req);
  next();
}

function deny(res: Response, status: number, error: string): Response {
  return res.status(status).json({ error });
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.igUser) {
    deny(res, 401, 'Authentication required');
    return;
  }
  next();
}

export function requireOperator(req: Request, res: Response, next: NextFunction): void {
  if (!req.igUser) {
    deny(res, 401, 'Authentication required');
    return;
  }
  if (!['ADMIN', 'OPERATOR'].includes(req.igUser.role)) {
    deny(res, 403, 'Operator role required');
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.igUser) {
    deny(res, 401, 'Authentication required');
    return;
  }
  if (req.igUser.role !== 'ADMIN') {
    deny(res, 403, 'Admin role required');
    return;
  }
  next();
}

/** Bootstrap ADMIN rows from ADMIN_EMAILS (comma separated). Idempotent. */
export function ensureAdmins(): number {
  const raw = process.env.ADMIN_EMAILS || '';
  const emails = raw
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value.includes('@'));
  if (emails.length === 0) return 0;

  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO users
      (id, google_sub, email, display_name, photo_url, email_verified, provider, created_at, last_seen_at, signin_count, role)
    VALUES (?, NULL, ?, 'InfraGuard Admin', NULL, 1, 'bootstrap', ?, ?, 1, 'ADMIN')
    ON CONFLICT(email) DO UPDATE SET role = 'ADMIN'
  `);
  for (const email of emails) {
    const id = `admin_${createHash('sha256').update(email).digest('hex').slice(0, 32)}`;
    stmt.run(id, email, now, now);
  }
  return emails.length;
}
