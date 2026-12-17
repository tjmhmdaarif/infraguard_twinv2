// Platform persistence: feature flags, audit log, user roles.
import { db } from '../db.ts';

export const DEFAULT_FLAGS: Record<string, boolean> = {
  vault_rbac: true,
  multi_llm_router: true,
  multi_node_failover: true,
  elephant_goldfish_ml: true,
  twin_simulated_network: true,
  real_data_aux_models: false,
};

const FLAG_KEYS = new Set(Object.keys(DEFAULT_FLAGS));

function parseEnvFlags(): Record<string, boolean> {
  try {
    const raw = process.env.FEATURE_FLAGS || '{}';
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Create platform tables/columns and seed flags from env defaults. */
export function ensurePlatformSchema(): void {
  const userColumns = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  if (!userColumns.some((column) => column.name === 'role')) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'VIEWER'");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS vault_secrets (
      id TEXT PRIMARY KEY,
      service TEXT NOT NULL,
      account TEXT NOT NULL,
      hint TEXT NOT NULL,
      iv_b64 TEXT NOT NULL,
      tag_b64 TEXT NOT NULL,
      ciphertext_b64 TEXT NOT NULL,
      key_version TEXT NOT NULL DEFAULT 'v1',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (service, account)
    );
    CREATE INDEX IF NOT EXISTS idx_vault_service ON vault_secrets (service);

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      outcome TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (created_at DESC);

    CREATE TABLE IF NOT EXISTS feature_flags (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const envFlags = parseEnvFlags();
  const now = new Date().toISOString();
  const insert = db.prepare(
    'INSERT INTO feature_flags (key, value, updated_at) VALUES (?, ?, ?)'
  );
  for (const [key, fallback] of Object.entries(DEFAULT_FLAGS)) {
    const exists = db.prepare('SELECT 1 FROM feature_flags WHERE key = ?').get(key);
    if (exists) continue;
    const value =
      key in envFlags ? Boolean(envFlags[key]) : Boolean(fallback);
    insert.run(key, value ? 'true' : 'false', now);
  }
}

export function getFlag(key: string): boolean {
  if (!FLAG_KEYS.has(key)) return Boolean(DEFAULT_FLAGS[key]);
  const row = db.prepare('SELECT value FROM feature_flags WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  if (!row) return Boolean(DEFAULT_FLAGS[key]);
  return ['1', 'true', 'on', 'yes'].includes(String(row.value).toLowerCase());
}

export function setFlag(key: string, value: boolean): void {
  if (!FLAG_KEYS.has(key)) throw new Error(`Unknown feature flag: ${key}`);
  db.prepare(`
    INSERT INTO feature_flags (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, value ? 'true' : 'false', new Date().toISOString());
}

export function listFlags(): Record<string, boolean> {
  const rows = db.prepare('SELECT key, value FROM feature_flags').all() as { key: string; value: string }[];
  const out: Record<string, boolean> = { ...DEFAULT_FLAGS };
  for (const row of rows) if (FLAG_KEYS.has(row.key)) out[row.key] = row.value === 'true';
  return out;
}

export function getUserRole(userId: string): string {
  const row = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as
    | { role: string }
    | undefined;
  return String(row?.role || 'VIEWER').toUpperCase();
}

export function addAuditLog(
  actor: string,
  action: string,
  target: string,
  outcome: string,
  detail: unknown = {}
): void {
  db.prepare(`
    INSERT INTO audit_log (id, actor, action, target, outcome, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    String(actor || 'system').slice(0, 120),
    String(action).slice(0, 120),
    String(target).slice(0, 200),
    String(outcome).slice(0, 40),
    JSON.stringify(detail).slice(0, 4000),
    new Date().toISOString()
  );
}

export function listAuditLogs(limit = 50): Array<{
  id: string;
  actor: string;
  action: string;
  target: string;
  outcome: string;
  detail: unknown;
  created_at: string;
}> {
  const rows = db.prepare('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?').all(Math.max(1, Math.min(500, limit))) as {
    id: string;
    actor: string;
    action: string;
    target: string;
    outcome: string;
    detail_json: string;
    created_at: string;
  }[];
  return rows.map((row) => {
    let detail: unknown = {};
    try {
      detail = JSON.parse(row.detail_json);
    } catch {
      detail = {};
    }
    return { ...row, detail };
  });
}
