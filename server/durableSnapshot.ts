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

function listTables(): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    .map((row) => row.name)
    .filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
}

function readSnapshot(): Record<string, unknown[]> {
  const snapshot: Record<string, unknown[]> = {};
  for (const table of listTables()) {
    snapshot[table] = db.prepare(`SELECT * FROM "${table}"`).all() as unknown[];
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
  try {
    await ensureSnapshotTable();
    const payload = readSnapshot();
    const rowCount = localRowCount();
    await pool.query(
      `INSERT INTO ${SNAPSHOT_TABLE} (snapshot_id, payload, row_count, updated_at)
       VALUES (1, $1::jsonb, $2, NOW())
       ON CONFLICT (snapshot_id) DO UPDATE SET payload = EXCLUDED.payload, row_count = EXCLUDED.row_count, updated_at = NOW()`,
      [JSON.stringify(payload), rowCount],
    );
  } catch (error) {
    console.error('[durable-db] persist failed:', error instanceof Error ? error.message : error);
  }
}

export async function closeDurableDatabase(): Promise<void> {
  await pool?.end();
}
