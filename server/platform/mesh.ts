// Multi-node bridge mesh: 5-node topology, 2s beacons, 6s cutoff election,
// HS256 device JWTs, epoch-guarded idempotent override ingest, priority flush.
// Cross-worker state is shared via Redis (REDIS_URL) with SQLite persistence as the durable store.
console.log('[mesh.ts] module evaluating');
import { createHmac, timingSafeEqual, randomUUID } from 'crypto';
import { db, insertTelemetryReading } from '../db.ts';
import { SENSOR_REGISTRY } from '../config.ts';
import { broadcastSse } from '../pipeline.ts';
import { createClient } from 'redis';

export const NODE_IDS = {
  master: 'NODE-Z5-BASE',
  candidates: ['NODE-Z4-PYLON', 'NODE-Z1-NORTH'],
} as const;

const REDIS_KEYS = {
  meshState: 'mesh:state',
  meshNodes: 'mesh:nodes',
} as const;

let redisMeshClient: Awaited<ReturnType<typeof createClient>> | null = null;
let redisMeshReady = false;

async function getRedisMeshClient(): Promise<Awaited<ReturnType<typeof createClient>> | null> {
  if (redisMeshClient && redisMeshReady) return redisMeshClient;
  const url = (process.env.REDIS_URL || '').trim();
  if (!url) return null;
  try {
    const client = createClient({ url, RESP: 2 });
    client.on('error', (err) => {
      redisMeshReady = false;
      console.warn('[mesh] redis error:', err.message);
    });
    await client.connect();
    redisMeshClient = client as unknown as Awaited<ReturnType<typeof createClient>>;
    redisMeshReady = true;
    console.log('[mesh] Redis mesh state sync enabled');
    return client as unknown as Awaited<ReturnType<typeof createClient>>;
  } catch (err) {
    console.warn('[mesh] Redis unavailable, using SQLite-only:', (err as Error).message);
    return null;
  }
}

/** Read mesh state synchronously from SQLite (for meshStatus endpoint). */
export function getMeshStateSync(): MeshState {
  const row = db.prepare('SELECT * FROM mesh_state WHERE id = 1').get() as Row | undefined;
  if (!row) return { current_epoch: 1, active_substitute: null, master_id: 'NODE-Z5-BASE', received: 0, duplicates: 0, rejected: 0, flushed: 0 };
  return {
    current_epoch: row.current_epoch,
    active_substitute: row.active_substitute,
    master_id: row.master_id,
    received: row.received,
    duplicates: row.duplicates,
    rejected: row.rejected,
    flushed: row.flushed,
  };
}

/** Read mesh state from Redis (fast path) or SQLite (fallback). */
export async function getMeshStateAsync(): Promise<MeshState> {
  const client = await getRedisMeshClient();
  if (client) {
    try {
      const raw = await client.get(REDIS_KEYS.meshState);
      if (raw) {
        const parsed = JSON.parse(raw) as MeshState;
        if (parsed && typeof parsed.current_epoch === 'number') return parsed;
      }
    } catch { /* fall through to SQLite */ }
  }
  return getMeshStateSync();
}

/** Write mesh state to both Redis (fast) and SQLite (durable). */
export async function setMeshStateAsync(patch: Partial<MeshState>): Promise<MeshState> {
  const current = await getMeshStateAsync();
  const next = { ...current, ...patch };
  const nowIso = new Date().toISOString();

  // SQLite write (durable)
  db.prepare(
    'UPDATE mesh_state SET current_epoch = ?, active_substitute = ?, master_id = ?, received = ?, duplicates = ?, rejected = ?, flushed = ?, updated_at = ? WHERE id = 1'
  ).run(
    next.current_epoch,
    next.active_substitute,
    next.master_id,
    next.received,
    next.duplicates,
    next.rejected,
    next.flushed,
    nowIso
  );

  // Redis write (fast cross-worker sync)
  const client = await getRedisMeshClient();
  if (client) {
    try {
      await client.set(REDIS_KEYS.meshState, JSON.stringify(next));
    } catch { /* non-fatal */ }
  }

  return next;
}

export function initPubSub(): Promise<void> {
  return Promise.resolve();
}

/** Initialize Redis mesh client at startup (fire-and-forget; falls back to SQLite). */
export async function initMeshRedis(): Promise<void> {
  await getRedisMeshClient();
}

export interface MeshNode {
  node_id: string;
  zone_id: string;
  role: 'MASTER_GATEWAY' | 'SLAVE_SENSOR' | 'SUBSTITUTE_MASTER';
  gateway_capable: number;
  sensors: string;
  cellular_up: number;
  battery_pct: number;
  rssi: number;
  last_beacon_at: string | null;
  epoch_id: number;
}

export interface MeshState {
  current_epoch: number;
  active_substitute: string | null;
  master_id: string;
  received: number;
  duplicates: number;
  rejected: number;
  flushed: number;
}

const SENSOR_BY_ID = new Map(SENSOR_REGISTRY.map((sensor) => [sensor.sensor_id, sensor]));

const NODE_REGISTRY: Omit<MeshNode, 'cellular_up' | 'battery_pct' | 'rssi' | 'last_beacon_at' | 'epoch_id'>[] = [
  {
    node_id: 'NODE-Z1-NORTH',
    zone_id: 'Z1-DECK-NORTH',
    role: 'SLAVE_SENSOR',
    gateway_capable: 1,
    sensors: 'SEN-01,SEN-02',
  },
  {
    node_id: 'NODE-Z2-DRAIN',
    zone_id: 'Z2-DRAINAGE',
    role: 'SLAVE_SENSOR',
    gateway_capable: 0,
    sensors: 'SEN-03',
  },
  {
    node_id: 'NODE-Z3-MIDSPAN',
    zone_id: 'Z3-MIDSPAN',
    role: 'SLAVE_SENSOR',
    gateway_capable: 0,
    sensors: 'SEN-04,SEN-05,SEN-06',
  },
  {
    node_id: 'NODE-Z4-PYLON',
    zone_id: 'Z4-PYLON-WEST',
    role: 'SLAVE_SENSOR',
    gateway_capable: 1,
    sensors: 'SEN-07',
  },
  {
    node_id: 'NODE-Z5-BASE',
    zone_id: 'Z5-ABUTMENT-EAST',
    role: 'MASTER_GATEWAY',
    gateway_capable: 1,
    sensors: 'SEN-08,SEN-09',
  },
];

export function initMeshSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mesh_nodes (
      node_id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL,
      role TEXT NOT NULL,
      gateway_capable INTEGER NOT NULL DEFAULT 0,
      sensors TEXT NOT NULL DEFAULT '',
      cellular_up INTEGER NOT NULL DEFAULT 1,
      battery_pct REAL NOT NULL DEFAULT 100,
      rssi REAL NOT NULL DEFAULT -70,
      last_beacon_at TEXT,
      epoch_id INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS mesh_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      current_epoch INTEGER NOT NULL DEFAULT 1,
      active_substitute TEXT,
      master_id TEXT NOT NULL,
      received INTEGER NOT NULL DEFAULT 0,
      duplicates INTEGER NOT NULL DEFAULT 0,
      rejected INTEGER NOT NULL DEFAULT 0,
      flushed INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mesh_epochs (
      epoch_id INTEGER PRIMARY KEY,
      active_substitute TEXT,
      started_at TEXT NOT NULL,
      reason TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS override_inbox (
      id TEXT PRIMARY KEY,
      bridge_id TEXT NOT NULL,
      sensor_id TEXT NOT NULL,
      sample_timestamp_ms INTEGER NOT NULL,
      epoch_id INTEGER NOT NULL,
      priority INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      received_at TEXT NOT NULL,
      processed_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('RECEIVED', 'QUEUED', 'FLUSHED', 'DUPLICATE', 'REJECTED'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_override_idempotency
      ON override_inbox (bridge_id, sensor_id, sample_timestamp_ms);
    CREATE INDEX IF NOT EXISTS idx_override_queue ON override_inbox (priority, received_at);
  `);

  const now = new Date().toISOString();
  const insertNode = db.prepare(`
    INSERT INTO mesh_nodes (node_id, zone_id, role, gateway_capable, sensors, last_beacon_at, epoch_id)
    VALUES (?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(node_id) DO NOTHING
  `);
  for (const node of NODE_REGISTRY) {
    insertNode.run(node.node_id, node.zone_id, node.role, node.gateway_capable, node.sensors, now);
  }

  const state = db.prepare('SELECT id FROM mesh_state WHERE id = 1').get();
  if (!state) {
    db.prepare(`
      INSERT INTO mesh_state (id, current_epoch, active_substitute, master_id, updated_at)
      VALUES (1, 1, NULL, 'NODE-Z5-BASE', ?)
    `).run(now);
  }
}

interface Row {
  current_epoch: number;
  active_substitute: string | null;
  master_id: string;
  received: number;
  duplicates: number;
  rejected: number;
  flushed: number;
}

function getStateRow(): Row {
  return db.prepare('SELECT * FROM mesh_state WHERE id = 1').get() as Row;
}

export function getMeshState(): MeshState {
  const row = getStateRow();
  return {
    current_epoch: row.current_epoch,
    active_substitute: row.active_substitute,
    master_id: row.master_id,
    received: row.received,
    duplicates: row.duplicates,
    rejected: row.rejected,
    flushed: row.flushed,
  };
}

export function listNodes(): MeshNode[] {
  return db.prepare('SELECT * FROM mesh_nodes ORDER BY node_id').all() as MeshNode[];
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function deviceSecret(): string {
  return process.env.DEVICE_JWT_SECRET || 'dev-device-jwt-secret-change-me';
}

export function signDeviceToken(
  payload: { sub: string; epoch: number; node_id?: string },
  options: { secret?: string; ttlSeconds?: number } = {}
): string {
  const secret = options.secret || deviceSecret();
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body = {
    ...payload,
    iat: now,
    exp: now + (options.ttlSeconds ?? 300),
  };
  const encoding = (value: unknown) => b64url(Buffer.from(JSON.stringify(value)));
  const signingInput = `${encoding(header)}.${encoding(body)}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

export function verifyDeviceToken(
  token: string | null | undefined,
  options: { secret?: string } = {}
): { sub: string; epoch: number; node_id?: string } | null {
  if (!token) return null;
  const secret = options.secret || deviceSecret();
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expected = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  try {
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      sub?: string;
      epoch?: number;
      node_id?: string;
      exp?: number;
    };
    if (!parsed.sub || typeof parsed.epoch !== 'number') return null;
    if (typeof parsed.exp === 'number' && parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { sub: parsed.sub, epoch: parsed.epoch, node_id: parsed.node_id };
  } catch {
    return null;
  }
}

function beaconAgeMs(iso: string | null): number | null {
  if (!iso) return null;
  return Date.now() - new Date(iso).getTime();
}

function electionScore(node: MeshNode): number {
  const cellular = node.cellular_up ? 100 : 0;
  const rssiNorm = Math.max(0, Math.min(100, (node.rssi + 100) / 2));
  return cellular + node.battery_pct + rssiNorm;
}

export interface FailoverResult {
  elected: boolean;
  epoch: number;
  node_id?: string;
  score?: number;
  reason?: string;
}

export async function evaluateFailover(now = new Date()): Promise<FailoverResult> {
  const state = await getMeshStateAsync();
  if (state.active_substitute) {
    return { elected: false, epoch: state.current_epoch, reason: 'substitute_already_active' };
  }

  const master = db.prepare('SELECT * FROM mesh_nodes WHERE node_id = ?').get(state.master_id) as
    | MeshNode
    | undefined;
  if (!master) return { elected: false, epoch: state.current_epoch, reason: 'master_missing' };

  const age = beaconAgeMs(master.last_beacon_at);
  // 3 consecutive missed 2s beacons = 6s cutoff.
  if (age === null || age <= 6000) {
    return { elected: false, epoch: state.current_epoch, reason: 'master_healthy' };
  }

  const candidates = listNodes()
    .filter((node) => node.node_id !== master.node_id && node.gateway_capable === 1)
    .map((node) => ({ node, score: electionScore(node) }))
    .filter(({ node }) => {
      const nodeAge = beaconAgeMs(node.last_beacon_at);
      return nodeAge !== null && nodeAge <= 30000;
    })
    .sort((a, b) => b.score - a.score);

  const chosen = candidates[0];
  if (!chosen) return { elected: false, epoch: state.current_epoch, reason: 'no_candidate_online' };

  const epoch = state.current_epoch + 1;
  const nowIso = now.toISOString();

  db.transaction(() => {
    db.prepare("UPDATE mesh_nodes SET role = 'SUBSTITUTE_MASTER' WHERE node_id = ?").run(chosen.node.node_id);
    db.prepare('UPDATE mesh_nodes SET role = ? WHERE node_id = ?').run('SLAVE_SENSOR', master.node_id);
    db.prepare(`INSERT INTO mesh_epochs (epoch_id, active_substitute, started_at, reason)
      VALUES (?, ?, ?, 'master_beacon_loss_3_consecutive')`).run(
      epoch, chosen.node.node_id, nowIso
    );
  })();

  // Update counters via async Redis-backed state
  const updated = await setMeshStateAsync({
    current_epoch: epoch,
    active_substitute: chosen.node.node_id,
    received: state.received,
    duplicates: state.duplicates,
    rejected: state.rejected,
    flushed: state.flushed,
  });

  broadcastSse('mesh.failover', {
    epoch,
    master_id: master.node_id,
    substitute_id: chosen.node.node_id,
    score: chosen.score,
    reason: 'master_beacon_loss_3_consecutive',
    timestamp: nowIso,
  });

  return { elected: true, epoch, node_id: chosen.node.node_id, score: chosen.score };
}

export function simulateMasterCutoff(): FailoverResult | Promise<FailoverResult> {
  db.prepare("UPDATE mesh_nodes SET last_beacon_at = ? WHERE node_id = 'NODE-Z5-BASE'").run(
    new Date(Date.now() - 12000).toISOString()
  );
  return evaluateFailover();
}

export async function restoreMaster(): Promise<{ ok: boolean; epoch: number; reason?: string }> {
  const state = await getMeshStateAsync();
  const epoch = state.current_epoch + 1;
  const nowIso = new Date().toISOString();
  db.transaction(() => {
    db.prepare("UPDATE mesh_nodes SET role = 'MASTER_GATEWAY', last_beacon_at = ? WHERE node_id = 'NODE-Z5-BASE'").run(nowIso);
    if (state.active_substitute) {
      db.prepare("UPDATE mesh_nodes SET role = 'SLAVE_SENSOR' WHERE node_id = ?").run(state.active_substitute);
    }
    db.prepare(`INSERT INTO mesh_epochs (epoch_id, active_substitute, started_at, reason)
      VALUES (?, NULL, ?, 'manual_restore_master')`).run(epoch, nowIso);
  })();
  await setMeshStateAsync({
    current_epoch: epoch,
    active_substitute: null,
    master_id: 'NODE-Z5-BASE',
    received: state.received,
    duplicates: state.duplicates,
    rejected: state.rejected,
    flushed: state.flushed,
  });
  broadcastSse('mesh.restore', { epoch, master_id: 'NODE-Z5-BASE', timestamp: nowIso });
  return { ok: true, epoch };
}

export function recordBeacon(
  nodeId: string,
  patch: Partial<Pick<MeshNode, 'cellular_up' | 'battery_pct' | 'rssi' | 'role'>> = {}
): MeshNode | null {
  const existing = db.prepare('SELECT * FROM mesh_nodes WHERE node_id = ?').get(nodeId) as MeshNode | undefined;
  if (!existing) return null;
  db.prepare(`
    UPDATE mesh_nodes
    SET last_beacon_at = ?, cellular_up = ?, battery_pct = ?, rssi = ?,
        role = COALESCE(?, role)
    WHERE node_id = ?
  `).run(
    new Date().toISOString(),
    patch.cellular_up ?? existing.cellular_up,
    patch.battery_pct ?? existing.battery_pct,
    patch.rssi ?? existing.rssi,
    patch.role ?? null,
    nodeId
  );
  return listNodes().find((node) => node.node_id === nodeId) || null;
}

export interface OverrideInput {
  bridge_id: string;
  sensor_id: string;
  sample_timestamp_ms: number;
  value: number;
  unit?: string;
  metric_name?: string;
  zone_id?: string;
  priority?: 0 | 1;
}

export interface OverrideResult {
  status: number;
  body: Record<string, unknown>;
}

function processOverride(inboxId: string): boolean {
  const row = db.prepare('SELECT * FROM override_inbox WHERE id = ?').get(inboxId) as
    | {
        id: string;
        bridge_id: string;
        sensor_id: string;
        sample_timestamp_ms: number;
        epoch_id: number;
        priority: number;
        payload_json: string;
      }
    | undefined;
  if (!row) return false;

  let payload: OverrideInput;
  try {
    payload = JSON.parse(row.payload_json) as OverrideInput;
  } catch {
    db.prepare("UPDATE override_inbox SET status = 'REJECTED', processed_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      inboxId
    );
    return false;
  }

  const meta = SENSOR_BY_ID.get(payload.sensor_id);
  const zone = payload.zone_id || meta?.zone_id || 'UNKNOWN';
  const metric = payload.metric_name || meta?.metric_name || payload.sensor_id;
  const unit = payload.unit || meta?.unit || '';

  insertTelemetryReading({
    timestamp: new Date(row.sample_timestamp_ms).toISOString(),
    source_mode: 'HARDWARE_MQTT',
    bridge_id: row.bridge_id,
    zone_id: zone,
    sensor_id: payload.sensor_id,
    metric_name: metric,
    raw_value: payload.value,
    calibrated_value: payload.value,
    unit,
    health_score: 100,
    status: 'NORMAL',
  });

  db.prepare("UPDATE override_inbox SET status = 'FLUSHED', processed_at = ? WHERE id = ?").run(
    new Date().toISOString(),
    inboxId
  );
  db.prepare('UPDATE mesh_state SET flushed = flushed + 1, updated_at = ? WHERE id = 1').run(
    new Date().toISOString()
  );

  broadcastSse('telemetry.override', {
    inbox_id: row.id,
    epoch_id: row.epoch_id,
    priority: row.priority,
    bridge_id: row.bridge_id,
    sensor_id: payload.sensor_id,
    value: payload.value,
    timestamp: new Date(row.sample_timestamp_ms).toISOString(),
  });
  return true;
}

export function flushOverrides(): { flushed: number; remaining: number } {
  const rows = db.prepare(`
    SELECT id FROM override_inbox
    WHERE status IN ('RECEIVED', 'QUEUED')
    ORDER BY priority ASC, received_at ASC
  `).all() as { id: string }[];
  let flushed = 0;
  for (const row of rows) if (processOverride(row.id)) flushed += 1;
  const remaining = (
    db.prepare("SELECT COUNT(*) AS n FROM override_inbox WHERE status IN ('RECEIVED','QUEUED')").get() as { n: number }
  ).n;
  return { flushed, remaining };
}

export function handleOverride(
  payload: unknown,
  options: { token: string | null; epochHeader: number | null }
): OverrideResult {
  const verified = verifyDeviceToken(options.token);
  if (!verified) {
    return { status: 401, body: { error: 'Valid device JWT required' } };
  }

  const epoch = options.epochHeader && options.epochHeader > 0 ? options.epochHeader : verified.epoch;
  const state = getStateRow();
  if (epoch < state.current_epoch) {
    db.prepare('UPDATE mesh_state SET rejected = rejected + 1, updated_at = ? WHERE id = 1').run(
      new Date().toISOString()
    );
    return {
      status: 409,
      body: {
        error: 'stale_epoch',
        detail: 'override epoch is behind the active epoch',
        supplied_epoch: epoch,
        current_epoch: state.current_epoch,
      },
    };
  }

  const inputs: OverrideInput[] = Array.isArray((payload as any)?.readings)
    ? ((payload as any).readings as OverrideInput[])
    : [payload as OverrideInput];

  const results: Record<string, unknown>[] = [];
  for (const input of inputs) {
    if (!input?.bridge_id || !input?.sensor_id || !Number.isFinite(Number(input.value))) {
      results.push({ status: 400, error: 'invalid_override' });
      continue;
    }
    const sampleMs = Number(input.sample_timestamp_ms);
    if (!Number.isFinite(sampleMs)) {
      results.push({ status: 400, error: 'invalid_sample_timestamp' });
      continue;
    }

    db.prepare(`
      INSERT INTO override_inbox
        (id, bridge_id, sensor_id, sample_timestamp_ms, epoch_id, priority, payload_json, received_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED')
      ON CONFLICT(bridge_id, sensor_id, sample_timestamp_ms) DO NOTHING
    `).run(
      randomUUID(),
      input.bridge_id,
      input.sensor_id,
      sampleMs,
      epoch,
      input.priority === 0 ? 0 : 1,
      JSON.stringify(input),
      new Date().toISOString()
    );

    const duplicate = (
      db.prepare('SELECT changes() AS n').get() as { n: number }
    ).n === 0;
    if (duplicate) {
      db.prepare('UPDATE mesh_state SET duplicates = duplicates + 1, updated_at = ? WHERE id = 1').run(
        new Date().toISOString()
      );
      results.push({ status: 200, result: 'duplicate' });
      continue;
    }

    db.prepare('UPDATE mesh_state SET received = received + 1, updated_at = ? WHERE id = 1').run(
      new Date().toISOString()
    );

    if (input.priority === 0) {
      const row = db.prepare(
        'SELECT id FROM override_inbox WHERE bridge_id = ? AND sensor_id = ? AND sample_timestamp_ms = ?'
      ).get(input.bridge_id, input.sensor_id, sampleMs) as { id: string };
      const flushed = processOverride(row.id);
      results.push({ status: 200, result: flushed ? 'flushed' : 'error', priority: 0 });
    } else {
      db.prepare("UPDATE override_inbox SET status = 'QUEUED' WHERE bridge_id = ? AND sensor_id = ? AND sample_timestamp_ms = ?").run(
        input.bridge_id,
        input.sensor_id,
        sampleMs
      );
      results.push({ status: 200, result: 'queued', priority: 1 });
    }
  }

  return { status: 200, body: { results, epoch, active_substitute: state.active_substitute } };
}

export function meshStatus(): Record<string, unknown> {
  const state = getMeshStateSync();
  const nodes = listNodes().map((node) => {
    const age = beaconAgeMs(node.last_beacon_at);
    return {
      node_id: node.node_id,
      zone_id: node.zone_id,
      role: node.role,
      gateway_capable: Boolean(node.gateway_capable),
      sensors: node.sensors.split(',').filter(Boolean),
      cellular_up: Boolean(node.cellular_up),
      battery_pct: node.battery_pct,
      rssi: node.rssi,
      last_beacon_at: node.last_beacon_at,
      beacon_age_seconds: age === null ? null : Math.round(age / 1000),
      epoch_id: node.epoch_id,
    };
  });
  const queue = db.prepare(
    "SELECT COUNT(*) AS n FROM override_inbox WHERE status IN ('RECEIVED','QUEUED')"
  ).get() as { n: number };
  const totals = db.prepare('SELECT COUNT(*) AS n FROM override_inbox').get() as { n: number };
  return {
    current_epoch: state.current_epoch,
    active_substitute: state.active_substitute,
    master_id: state.master_id,
    nodes,
    queue_depth: queue.n,
    inbox_total: totals.n,
    counters: {
      received: state.received,
      duplicates: state.duplicates,
      rejected: state.rejected,
      flushed: state.flushed,
    },
    redis_mesh_sync: redisMeshReady ? 'redis' : 'sqlite-only',
  };
}
