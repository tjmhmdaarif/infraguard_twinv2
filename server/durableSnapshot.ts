import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { db } from './db.ts';

const connectionString = process.env.DATABASE_URL?.trim();
const pool = connectionString
  ? new Pool({
      connectionString,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ssl: true,
    })
  : null;

const SNAPSHOT_TABLE = 'infraguard_sqlite_snapshots';
const HISTORY_TABLE = 'infraguard_snapshot_history';

let lastPersistedAt: string | null = null;
let lastPersistedHash: string | null = null;
let lastPersistedRowCount: number | null = null;
let lastPersistError: string | null = null;

function listTables(): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    .map((row) => row.name)
    .filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
}

// Snapshot is a durability/restore mechanism, not a full archive: cap rows per table so the
// JSON payload stays under Node's string limit (4.5M telemetry rows alone would blow past it).
const SNAPSHOT_MAX_ROWS_PER_TABLE = 5000;

function readSnapshot(): Record<string, unknown[]> {
  const snapshot: Record<string, unknown[]> = {};
  for (const table of listTables()) {
    const rows = db.prepare(`SELECT * FROM "${table}" LIMIT ${SNAPSHOT_MAX_ROWS_PER_TABLE}`).all() as unknown[];
    if (rows.length > 0) snapshot[table] = rows;
  }
  return snapshot;
}

function localRowCount(): number {
  const tables = ['telemetry_readings', 'alerts', 'acknowledgments', 'notification_logs'];
  return tables.reduce((total, table) => {
    try {
      return total + Number((db.prepare(`SELECT COUNT(*) as count FROM "${table}"`).get() as { count: number }).count);
    } catch {
      return total;
    }
  }, 0);
}

async function ensureSnapshotTable(): Promise<void> {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${SNAPSHOT_TABLE} (
      snapshot_id INTEGER PRIMARY KEY,
      payload JSONB NOT NULL,
      row_count INTEGER NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE} (
      history_id BIGSERIAL PRIMARY KEY,
      snapshot_hash TEXT NOT NULL,
      payload JSONB NOT NULL,
      row_count INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

export function isDurableDatabaseConfigured(): boolean {
  return Boolean(pool);
}

export async function hydrateFromDurable(): Promise<{ configured: boolean; restored: boolean; row_count: number }> {
  if (!pool) return { configured: false, restored: false, row_count: localRowCount() };
  try {
    await ensureSnapshotTable();
    const result = await pool.query<{ payload: Record<string, unknown[]>; row_count: number }>(
      `SELECT payload, row_count FROM ${SNAPSHOT_TABLE} WHERE snapshot_id = 1`,
    );
    const row = result.rows[0];
    if (!row?.payload || !row.row_count) {
      return { configured: true, restored: false, row_count: localRowCount() };
    }

    const localTables = new Set(listTables());
    const snapshot = row.payload;
    const restore = db.transaction(() => {
      for (const [table, rows] of Object.entries(snapshot)) {
        if (!localTables.has(table) || !Array.isArray(rows) || rows.length === 0) continue;
        const columns = Object.keys(rows[0] as Record<string, unknown>).filter((column) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(column));
        if (!columns.length) continue;
        const quotedColumns = columns.map((column) => `"${column}"`).join(', ');
        const placeholders = columns.map(() => '?').join(', ');
        const insert = db.prepare(`INSERT OR REPLACE INTO "${table}" (${quotedColumns}) VALUES (${placeholders})`);
        for (const item of rows as Record<string, unknown>[]) {
          insert.run(...columns.map((column) => item[column] ?? null));
        }
      }
    });
    restore();
    return { configured: true, restored: true, row_count: localRowCount() };
  } catch (error) {
    console.error('[durable-db] hydrate failed:', error instanceof Error ? error.message : error);
    return { configured: true, restored: false, row_count: localRowCount() };
  }
}

export async function persistDurableSnapshot(): Promise<void> {
  if (!pool) return;
  // Retry with backoff: the Neon pooler can drop connections transiently, and a
  // failed snapshot must not be silently lost (the local SQLite store remains durable).
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await ensureSnapshotTable();
      const payload = readSnapshot();
      const rowCount = localRowCount();
      const payloadText = JSON.stringify(payload);
      const snapshotHash = createHash('sha256').update(payloadText).digest('hex');
      const persistedAt = new Date().toISOString();
      await pool.query(
        `INSERT INTO ${SNAPSHOT_TABLE} (snapshot_id, payload, row_count, updated_at)
         VALUES (1, $1::jsonb, $2, NOW())
         ON CONFLICT (snapshot_id) DO UPDATE SET payload = EXCLUDED.payload, row_count = EXCLUDED.row_count, updated_at = NOW()`,
        [payloadText, rowCount],
      );
      await pool.query(
        `INSERT INTO ${HISTORY_TABLE} (snapshot_hash, payload, row_count, created_at)
         VALUES ($1, $2::jsonb, $3, $4)
         ON CONFLICT DO NOTHING`,
        [snapshotHash, payloadText, rowCount, persistedAt],
      );
      await pool.query(
        `DELETE FROM ${HISTORY_TABLE}
         WHERE history_id NOT IN (SELECT history_id FROM ${HISTORY_TABLE} ORDER BY created_at DESC LIMIT 10)`,
      );
      lastPersistedAt = persistedAt;
      lastPersistedHash = snapshotHash;
      lastPersistedRowCount = rowCount;
      lastPersistError = null;
      return;
    } catch (error) {
      lastErr = error;
      if (attempt < 3) {
        const backoff = 100 * Math.pow(2, attempt);
        console.warn(`[durable-db] persist attempt ${attempt + 1}/4 failed, retrying in ${backoff}ms:`, error instanceof Error ? error.message : error);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
  }
  lastPersistError = lastErr instanceof Error ? lastErr.message : String(lastErr);
  console.error('[durable-db] persist failed after 4 attempts:', lastPersistError);
}

export async function getDurableDatabaseStatus(): Promise<Record<string, unknown>> {
  if (!pool) return { configured: false };
  try {
    await ensureSnapshotTable();
    const result = await pool.query<{ snapshot_hash: string; row_count: number; created_at: string }>(
      `SELECT snapshot_hash, row_count, created_at FROM ${HISTORY_TABLE} ORDER BY created_at DESC LIMIT 1`,
    );
    const history = await pool.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM ${HISTORY_TABLE}`);
    const latest = result.rows[0];
    return {
      configured: true,
      history_count: Number(history.rows[0]?.count || 0),
      last_snapshot: latest ? {
        hash: latest.snapshot_hash,
        row_count: Number(latest.row_count),
        created_at: latest.created_at,
      } : null,
      last_persist_error: lastPersistError,
    };
  } catch (error) {
    return { configured: true, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function closeDurableDatabase(): Promise<void> {
  await pool?.end();
}
