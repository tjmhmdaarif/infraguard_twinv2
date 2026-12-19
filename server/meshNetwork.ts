import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  MeshElectionMode,
  MeshEventRecord,
  MeshEventType,
  MeshFaultCause,
  MeshNodeRecord,
  MeshNodeRole,
  MeshOperatingMode,
  MeshPacketDeliveryStatus,
  MeshPacketRecord,
  MeshPacketVerificationStatus,
  MeshSnapshot,
  MeshStateRecord,
  TelemetryReading,
} from '../src/types/infraguard.ts';
import { BRIDGE_MODELS, SENSOR_REGISTRY } from './config.ts';
import { db } from './db.ts';
import { SYNC_ROOT_DIR } from './syncRoot.ts';

export const BASE_STATION_NODE_ID = 'GW-BASE-01';

export const LORAWAN_BAND_PLAN = {
  region: 'IN865',
  bandwidth_khz: 125,
  coding_rate: '4/5',
  device_class: 'Class A / C',
  base_frequency_mhz: 865.0625,
} as const;

export const FAULT_CAUSE_LABELS: Record<MeshFaultCause, string> = {
  NONE: 'Nominal — no active fault',
  BASE_POWER_LOSS: 'Base Station Power Loss',
  BACKHAUL_FIBER_CUT: 'Backhaul Fiber Cut',
  STORM_ATTENUATION: 'Severe Storm RF Attenuation',
  RF_INTERFERENCE: 'RF Interference / Jamming',
  GATEWAY_UPLINK_CUT: 'Gateway Uplink Cut',
  MANUAL_DRILL: 'Operator Failover Drill',
};

export const VALID_FAULT_CAUSES = new Set<string>(Object.keys(FAULT_CAUSE_LABELS));

interface NodeTemplate {
  node_id: string;
  label: string;
  short_label: string;
  zone_id: string;
  is_base_station: boolean;
  sensor_ids: string[];
  position_3d: [number, number, number];
  battery_pct: number;
  rssi_dbm: number;
  snr_db: number;
  spreading_factor: number;
  frequency_mhz: number;
}

export const MESH_NODE_TEMPLATES: NodeTemplate[] = [
  {
    node_id: BASE_STATION_NODE_ID,
    label: 'Land Base Station',
    short_label: 'BASE-01',
    zone_id: 'OFF-BRIDGE-EAST',
    is_base_station: true,
    sensor_ids: [],
    // Seated flush on the east river embankment (y = 0), clearly outside the bridge deck
    position_3d: [21.5, 0, -8.5],
    battery_pct: 100,
    rssi_dbm: -62,
    snr_db: 11.5,
    spreading_factor: 7,
    frequency_mhz: 865.0625,
  },
  {
    node_id: 'NODE-Z1',
    label: 'North Deck Relay',
    short_label: 'N1 · Deck',
    zone_id: 'Z1-DECK-NORTH',
    is_base_station: false,
    sensor_ids: ['SEN-01', 'SEN-02'],
    position_3d: [-11.5, 2.35, -3.15],
    battery_pct: 93,
    rssi_dbm: -88,
    snr_db: 7.2,
    spreading_factor: 9,
    frequency_mhz: 865.0625,
  },
  {
    node_id: 'NODE-Z2',
    label: 'Drainage Relay',
    short_label: 'N2 · Drain',
    zone_id: 'Z2-DRAINAGE',
    is_base_station: false,
    sensor_ids: ['SEN-03'],
    position_3d: [-5.5, 2.25, 3.15],
    battery_pct: 89,
    rssi_dbm: -84,
    snr_db: 8.1,
    spreading_factor: 9,
    frequency_mhz: 865.4025,
  },
  {
    node_id: 'NODE-Z3',
    label: 'Midspan Hub Node',
    short_label: 'N3 · Mid',
    zone_id: 'Z3-MIDSPAN',
    is_base_station: false,
    sensor_ids: ['SEN-04', 'SEN-05', 'SEN-06'],
    position_3d: [0.0, 2.55, -3.2],
    battery_pct: 96,
    rssi_dbm: -79,
    snr_db: 9.4,
    spreading_factor: 8,
    frequency_mhz: 865.985,
  },
  {
    node_id: 'NODE-Z4',
    label: 'West Pylon Relay',
    short_label: 'N4 · Pylon',
    zone_id: 'Z4-PYLON-WEST',
    is_base_station: false,
    sensor_ids: ['SEN-07'],
    position_3d: [-6.5, 7.25, -1.65],
    battery_pct: 91,
    rssi_dbm: -81,
    snr_db: 8.9,
    spreading_factor: 8,
    frequency_mhz: 865.4025,
  },
  {
    node_id: 'NODE-Z5',
    label: 'East Abutment Relay',
    short_label: 'N5 · East',
    zone_id: 'Z5-ABUTMENT-EAST',
    is_base_station: false,
    sensor_ids: ['SEN-08'],
    position_3d: [12.0, 2.35, -3.15],
    battery_pct: 92,
    rssi_dbm: -71,
    snr_db: 10.8,
    spreading_factor: 7,
    frequency_mhz: 865.0625,
  },
  {
    node_id: 'NODE-Z6',
    label: 'South Pier Relay',
    short_label: 'N6 · Pier',
    zone_id: 'Z6-PIER-SOUTH',
    is_base_station: false,
    sensor_ids: ['SEN-09'],
    position_3d: [6.5, 2.25, 3.15],
    battery_pct: 86,
    rssi_dbm: -78,
    snr_db: 9.1,
    spreading_factor: 8,
    frequency_mhz: 865.985,
  },
];

const SENSOR_TO_NODE_ID = new Map<string, string>();
for (const tpl of MESH_NODE_TEMPLATES) {
  for (const sid of tpl.sensor_ids) {
    SENSOR_TO_NODE_ID.set(sid, tpl.node_id);
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS mesh_state (
    bridge_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK (mode IN ('NORMAL', 'FAILOVER', 'FLUSHING')),
    base_station_online INTEGER NOT NULL DEFAULT 1,
    fault_cause TEXT NOT NULL DEFAULT 'NONE',
    fault_detail TEXT NOT NULL DEFAULT '',
    weather_auto_failover INTEGER NOT NULL DEFAULT 1,
    election_mode TEXT NOT NULL CHECK (election_mode IN ('AUTO', 'MANUAL')) DEFAULT 'AUTO',
    active_master_id TEXT NOT NULL DEFAULT 'GW-BASE-01',
    sub_master_id TEXT,
    manual_sub_master_id TEXT,
    buffered_count INTEGER NOT NULL DEFAULT 0,
    last_flush_count INTEGER NOT NULL DEFAULT 0,
    last_flush_at TEXT,
    total_delivered INTEGER NOT NULL DEFAULT 0,
    total_flushed INTEGER NOT NULL DEFAULT 0,
    total_verified INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mesh_nodes (
    bridge_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    label TEXT NOT NULL,
    short_label TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    is_base_station INTEGER NOT NULL DEFAULT 0,
    sensor_ids_json TEXT NOT NULL,
    position_3d_json TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('MASTER', 'SUB_MASTER', 'SLAVE', 'OFFLINE')),
    online INTEGER NOT NULL DEFAULT 1,
    battery_pct REAL NOT NULL,
    rssi_dbm REAL NOT NULL,
    snr_db REAL NOT NULL,
    spreading_factor INTEGER NOT NULL DEFAULT 8,
    frequency_mhz REAL NOT NULL DEFAULT 865.0625,
    election_score REAL NOT NULL DEFAULT 0,
    last_seq INTEGER NOT NULL DEFAULT 0,
    packets_sent INTEGER NOT NULL DEFAULT 0,
    packets_buffered INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (bridge_id, node_id)
  );

  CREATE TABLE IF NOT EXISTS mesh_packets (
    packet_id TEXT PRIMARY KEY,
    bridge_id TEXT NOT NULL,
    origin_sensor_id TEXT NOT NULL,
    origin_node_id TEXT NOT NULL,
    seq_num INTEGER NOT NULL,
    hop_path_json TEXT NOT NULL,
    frequency_band TEXT NOT NULL,
    spreading_factor INTEGER NOT NULL,
    rssi_dbm REAL NOT NULL,
    snr_db REAL NOT NULL,
    airtime_ms REAL NOT NULL,
    payload_summary TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    checksum_sha256 TEXT NOT NULL,
    verification_status TEXT NOT NULL CHECK (verification_status IN ('VERIFIED', 'FAILED', 'DUPLICATE')),
    delivery_status TEXT NOT NULL CHECK (delivery_status IN ('DELIVERED_VERIFIED', 'BUFFERED', 'FLUSHED_VERIFIED', 'DROPPED')),
    buffered_by_node_id TEXT,
    created_at TEXT NOT NULL,
    flushed_at TEXT,
    verified_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_mesh_packets_bridge ON mesh_packets (bridge_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_mesh_packets_status ON mesh_packets (bridge_id, delivery_status, created_at ASC);

  CREATE TABLE IF NOT EXISTS mesh_events (
    event_id TEXT PRIMARY KEY,
    bridge_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    actor TEXT NOT NULL,
    score_snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_mesh_events_bridge ON mesh_events (bridge_id, created_at DESC);
`);

let broadcastFn: ((event: string, data: unknown) => void) | null = null;
const activeFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function setMeshBroadcastCallback(fn: (event: string, data: unknown) => void) {
  broadcastFn = fn;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function normalizeBridgeId(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  return BRIDGE_MODELS.some((b) => b.bridge_id === trimmed)
    ? trimmed
    : BRIDGE_MODELS[0].bridge_id;
}

/**
 * Deterministic composite election score (0–100):
 * 60% signal quality (70% RSSI + 30% SNR) + 40% battery level.
 */
export function computeElectionScore(rssiDbm: number, snrDb: number, batteryPct: number): number {
  const rssiNorm = clamp((rssiDbm + 125) / 65, 0, 1) * 100;
  const snrNorm = clamp((snrDb + 15) / 28, 0, 1) * 100;
  const signalScore = rssiNorm * 0.7 + snrNorm * 0.3;
  const batteryNorm = clamp(batteryPct, 0, 100);
  return Math.round((signalScore * 0.6 + batteryNorm * 0.4) * 10) / 10;
}

/**
 * Selects the highest-scoring eligible online bridge node (or honored manual pick).
 */
export function electSubstituteMaster(
  nodes: Array<
    Pick<MeshNodeRecord, 'node_id' | 'is_base_station' | 'online' | 'election_score' | 'rssi_dbm' | 'snr_db' | 'battery_pct'>
  >,
  manualSubMasterId: string | null,
  electionMode: MeshElectionMode
): { winnerId: string | null; reason: 'MANUAL' | 'AUTO' | 'NONE'; ranking: Array<{ node_id: string; score: number; rssi_dbm: number; battery_pct: number }> } {
  const eligible = nodes
    .filter((n) => !n.is_base_station && n.online)
    .map((n) => ({
      node_id: n.node_id,
      score:
        Number.isFinite(n.election_score) && n.election_score > 0
          ? n.election_score
          : computeElectionScore(n.rssi_dbm, n.snr_db, n.battery_pct),
      rssi_dbm: n.rssi_dbm,
      battery_pct: n.battery_pct,
    }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.node_id.localeCompare(b.node_id)));

  if (eligible.length === 0) {
    return { winnerId: null, reason: 'NONE', ranking: [] };
  }

  if (electionMode === 'MANUAL' && manualSubMasterId) {
    const manualMatch = eligible.find((n) => n.node_id === manualSubMasterId);
    if (manualMatch) {
      return { winnerId: manualMatch.node_id, reason: 'MANUAL', ranking: eligible };
    }
  }

  return { winnerId: eligible[0].node_id, reason: 'AUTO', ranking: eligible };
}

export function computePacketChecksum(canonicalPayload: string): string {
  return crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

export function verifyPacketChecksum(canonicalPayload: string, expectedHex: string): boolean {
  if (!expectedHex || !/^[a-f0-9]{64}$/i.test(expectedHex)) return false;
  const actual = computePacketChecksum(canonicalPayload);
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Approximate LoRaWAN time-on-air (ms) for BW 125 kHz, CR 4/5, explicit header, 8 preamble symbols.
 */
export function estimateLoRaAirtimeMs(spreadingFactor: number, payloadBytes = 24): number {
  const sf = clamp(Math.round(spreadingFactor), 7, 12);
  const bw = 125_000;
  const cr = 1; // 4/5
  const tSym = Math.pow(2, sf) / bw;
  const tPreamble = (8 + 4.25) * tSym;
  const de = sf >= 11 ? 1 : 0;
  const payloadSymbNb =
    8 + Math.max(Math.ceil((8 * payloadBytes - 4 * sf + 28 + 16) / (4 * (sf - 2 * de))) * (cr + 4), 0);
  return Math.round((tPreamble + payloadSymbNb * tSym) * 1000 * 10) / 10;
}

/**
 * Computes hop-by-hop LoRaWAN/mesh route from origin bridge node to the active master.
 * Far nodes or weakened links automatically relay via a midspan/east intermediate node.
 */
export function computeHopPath(
  originNodeId: string,
  targetMasterId: string,
  nodes: Array<Pick<MeshNodeRecord, 'node_id' | 'online' | 'position_3d' | 'rssi_dbm' | 'is_base_station'>>
): string[] {
  if (originNodeId === targetMasterId) return [originNodeId];
  const byId = new Map(nodes.map((n) => [n.node_id, n]));
  const origin = byId.get(originNodeId);
  const target = byId.get(targetMasterId);
  if (!origin || !target) return [originNodeId, targetMasterId];

  const dx = Math.abs(target.position_3d[0] - origin.position_3d[0]);
  const weakLink = origin.rssi_dbm < -92;

  if (targetMasterId === BASE_STATION_NODE_ID && (weakLink || dx > 30)) {
    const east = byId.get('NODE-Z5');
    if (east && east.online && east.node_id !== originNodeId) {
      return [originNodeId, east.node_id, targetMasterId];
    }
    const mid = byId.get('NODE-Z3');
    if (mid && mid.online && mid.node_id !== originNodeId) {
      return [originNodeId, mid.node_id, targetMasterId];
    }
  }

  if (targetMasterId !== BASE_STATION_NODE_ID && (weakLink || dx > 17)) {
    const mid = byId.get('NODE-Z3');
    if (mid && mid.online && mid.node_id !== originNodeId && mid.node_id !== targetMasterId) {
      return [originNodeId, mid.node_id, targetMasterId];
    }
  }

  return [originNodeId, targetMasterId];
}

function mapStateRow(row: any): MeshStateRecord {
  return {
    bridge_id: row.bridge_id,
    mode: row.mode as MeshOperatingMode,
    base_station_online: Boolean(row.base_station_online),
    fault_cause: (VALID_FAULT_CAUSES.has(row.fault_cause) ? row.fault_cause : 'NONE') as MeshFaultCause,
    fault_detail: row.fault_detail || '',
    weather_auto_failover: Boolean(row.weather_auto_failover),
    election_mode: (row.election_mode === 'MANUAL' ? 'MANUAL' : 'AUTO') as MeshElectionMode,
    active_master_id: row.active_master_id,
    sub_master_id: row.sub_master_id ?? null,
    manual_sub_master_id: row.manual_sub_master_id ?? null,
    buffered_count: Number(row.buffered_count || 0),
    last_flush_count: Number(row.last_flush_count || 0),
    last_flush_at: row.last_flush_at ?? null,
    total_delivered: Number(row.total_delivered || 0),
    total_flushed: Number(row.total_flushed || 0),
    total_verified: Number(row.total_verified || 0),
    updated_at: row.updated_at,
  };
}

function mapNodeRow(row: any): MeshNodeRecord {
  return {
    node_id: row.node_id,
    bridge_id: row.bridge_id,
    label: row.label,
    short_label: row.short_label,
    zone_id: row.zone_id,
    is_base_station: Boolean(row.is_base_station),
    sensor_ids: JSON.parse(row.sensor_ids_json || '[]'),
    position_3d: JSON.parse(row.position_3d_json || '[0,0,0]'),
    role: row.role as MeshNodeRole,
    online: Boolean(row.online),
    battery_pct: Number(row.battery_pct),
    rssi_dbm: Number(row.rssi_dbm),
    snr_db: Number(row.snr_db),
    spreading_factor: Number(row.spreading_factor),
    frequency_mhz: Number(row.frequency_mhz),
    election_score: Number(row.election_score),
    last_seq: Number(row.last_seq || 0),
    packets_sent: Number(row.packets_sent || 0),
    packets_buffered: Number(row.packets_buffered || 0),
    updated_at: row.updated_at,
  };
}

function mapPacketRow(row: any): MeshPacketRecord {
  return {
    packet_id: row.packet_id,
    bridge_id: row.bridge_id,
    origin_sensor_id: row.origin_sensor_id,
    origin_node_id: row.origin_node_id,
    seq_num: Number(row.seq_num),
    hop_path: JSON.parse(row.hop_path_json || '[]'),
    frequency_band: row.frequency_band,
    spreading_factor: Number(row.spreading_factor),
    rssi_dbm: Number(row.rssi_dbm),
    snr_db: Number(row.snr_db),
    airtime_ms: Number(row.airtime_ms),
    payload_summary: row.payload_summary,
    payload_json: row.payload_json,
    checksum_sha256: row.checksum_sha256,
    verification_status: row.verification_status as MeshPacketVerificationStatus,
    delivery_status: row.delivery_status as MeshPacketDeliveryStatus,
    buffered_by_node_id: row.buffered_by_node_id ?? null,
    created_at: row.created_at,
    flushed_at: row.flushed_at ?? null,
    verified_at: row.verified_at ?? null,
  };
}

function mapEventRow(row: any): MeshEventRecord {
  return {
    event_id: row.event_id,
    bridge_id: row.bridge_id,
    event_type: row.event_type as MeshEventType,
    title: row.title,
    detail: row.detail,
    actor: row.actor,
    score_snapshot: JSON.parse(row.score_snapshot_json || '[]'),
    created_at: row.created_at,
  };
}

function insertMeshEvent(params: {
  bridge_id: string;
  event_type: MeshEventType;
  title: string;
  detail: string;
  actor: string;
  score_snapshot?: Array<{ node_id: string; score: number; rssi_dbm: number; battery_pct: number }>;
  created_at?: string;
}): MeshEventRecord {
  const created_at = params.created_at || new Date().toISOString();
  const event_id = `MEV-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 5).toUpperCase()}`;
  const snapshot = params.score_snapshot ?? [];
  db.prepare(
    `INSERT INTO mesh_events (event_id, bridge_id, event_type, title, detail, actor, score_snapshot_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    event_id,
    params.bridge_id,
    params.event_type,
    params.title,
    params.detail,
    params.actor,
    JSON.stringify(snapshot),
    created_at
  );
  // Keep latest 120 events per bridge
  db.prepare(
    `DELETE FROM mesh_events
     WHERE bridge_id = ? AND event_id NOT IN (
       SELECT event_id FROM mesh_events WHERE bridge_id = ? ORDER BY created_at DESC LIMIT 120
     )`
  ).run(params.bridge_id, params.bridge_id);
  return {
    event_id,
    bridge_id: params.bridge_id,
    event_type: params.event_type,
    title: params.title,
    detail: params.detail,
    actor: params.actor,
    score_snapshot: snapshot,
    created_at,
  };
}

function readNodes(bridgeId: string): MeshNodeRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM mesh_nodes WHERE bridge_id = ? ORDER BY is_base_station DESC, node_id ASC`
    )
    .all(bridgeId);
  return rows.map(mapNodeRow);
}

function readState(bridgeId: string): MeshStateRecord | null {
  const row = db.prepare(`SELECT * FROM mesh_state WHERE bridge_id = ?`).get(bridgeId);
  return row ? mapStateRow(row) : null;
}

function recountBuffersAndTotals(bridgeId: string, nowIso: string): { buffered: number; delivered: number; flushed: number; verified: number } {
  const bufferedRow = db
    .prepare(`SELECT COUNT(*) AS c FROM mesh_packets WHERE bridge_id = ? AND delivery_status = 'BUFFERED'`)
    .get(bridgeId) as { c: number };
  const buffered = Number(bufferedRow?.c || 0);

  const byNode = db
    .prepare(
      `SELECT buffered_by_node_id, COUNT(*) AS c FROM mesh_packets
       WHERE bridge_id = ? AND delivery_status = 'BUFFERED' AND buffered_by_node_id IS NOT NULL
       GROUP BY buffered_by_node_id`
    )
    .all(bridgeId) as Array<{ buffered_by_node_id: string; c: number }>;
  const countMap = new Map(byNode.map((r) => [r.buffered_by_node_id, Number(r.c || 0)]));

  const nodes = readNodes(bridgeId);
  const updateBuf = db.prepare(`UPDATE mesh_nodes SET packets_buffered = ?, updated_at = ? WHERE bridge_id = ? AND node_id = ?`);
  for (const n of nodes) {
    updateBuf.run(countMap.get(n.node_id) || 0, nowIso, bridgeId, n.node_id);
  }

  const st = readState(bridgeId);
  const delivered = st?.total_delivered ?? 0;
  const flushed = st?.total_flushed ?? 0;
  const verified = st?.total_verified ?? 0;
  db.prepare(`UPDATE mesh_state SET buffered_count = ?, updated_at = ? WHERE bridge_id = ?`).run(buffered, nowIso, bridgeId);
  return { buffered, delivered, flushed, verified };
}

function pruneOldPackets(bridgeId: string) {
  db.prepare(
    `DELETE FROM mesh_packets
     WHERE bridge_id = ? AND delivery_status != 'BUFFERED' AND packet_id NOT IN (
       SELECT packet_id FROM mesh_packets
       WHERE bridge_id = ? AND delivery_status != 'BUFFERED'
       ORDER BY created_at DESC LIMIT 240
     )`
  ).run(bridgeId, bridgeId);
}

function emitBroadcast(bridgeId: string, meta?: Record<string, unknown>) {
  if (!broadcastFn) return;
  try {
    const snapshot = getMeshSnapshot(bridgeId, { packetLimit: 40, eventLimit: 25 });
    broadcastFn('mesh_update', { bridge_id: bridgeId, snapshot, ...(meta || {}) });
  } catch {
    // non-fatal
  }
}

export function ensureMeshInitialized(bridgeId: string): void {
  const safeId = normalizeBridgeId(bridgeId);
  const existing = readState(safeId);
  const nowIso = new Date().toISOString();

  if (!existing) {
    db.prepare(
      `INSERT INTO mesh_state (
        bridge_id, mode, base_station_online, fault_cause, fault_detail,
        weather_auto_failover, election_mode, active_master_id, sub_master_id, manual_sub_master_id,
        buffered_count, last_flush_count, last_flush_at, total_delivered, total_flushed, total_verified, updated_at
      ) VALUES (?, 'NORMAL', 1, 'NONE', 'Nominal — all bridge slave nodes reporting to Land Base Station.', 1, 'AUTO', ?, NULL, NULL, 0, 0, NULL, 0, 0, 0, ?)`
    ).run(safeId, BASE_STATION_NODE_ID, nowIso);
  }

  const existingNodes = readNodes(safeId);
  if (existingNodes.length < MESH_NODE_TEMPLATES.length) {
    const insertNode = db.prepare(
      `INSERT OR IGNORE INTO mesh_nodes (
        bridge_id, node_id, label, short_label, zone_id, is_base_station,
        sensor_ids_json, position_3d_json, role, online, battery_pct, rssi_dbm, snr_db,
        spreading_factor, frequency_mhz, election_score, last_seq, packets_sent, packets_buffered, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`
    );
    for (const tpl of MESH_NODE_TEMPLATES) {
      const score = tpl.is_base_station
        ? 100
        : computeElectionScore(tpl.rssi_dbm, tpl.snr_db, tpl.battery_pct);
      insertNode.run(
        safeId,
        tpl.node_id,
        tpl.label,
        tpl.short_label,
        tpl.zone_id,
        tpl.is_base_station ? 1 : 0,
        JSON.stringify(tpl.sensor_ids),
        JSON.stringify(tpl.position_3d),
        tpl.is_base_station ? 'MASTER' : 'SLAVE',
        tpl.battery_pct,
        tpl.rssi_dbm,
        tpl.snr_db,
        tpl.spreading_factor,
        tpl.frequency_mhz,
        score,
        nowIso
      );
    }
  }

  const pktCountRow = db
    .prepare(`SELECT COUNT(*) AS c FROM mesh_packets WHERE bridge_id = ?`)
    .get(safeId) as { c: number };
  if (Number(pktCountRow?.c || 0) === 0) {
    // Seed one baseline checksum-verified packet per bridge node so the ledger reflects an active mesh immediately
    const bridgeNodes = MESH_NODE_TEMPLATES.filter((t) => !t.is_base_station);
    const seedSamples: Record<string, { sensorId: string; summary: string; value: number; unit: string }> = {
      'NODE-Z1': { sensorId: 'SEN-01', summary: 'TEMP-01: 27.4 °C · HUM: 68.2 %', value: 27.4, unit: '°C' },
      'NODE-Z2': { sensorId: 'SEN-03', summary: 'RAIN-01: 3.6 % Wet (986 ADC)', value: 3.6, unit: '% Wet' },
      'NODE-Z3': { sensorId: 'SEN-06', summary: 'VIB-03 (AZ): 0.24 m/s² · AX/AY nominal', value: 0.24, unit: 'm/s²' },
      'NODE-Z4': { sensorId: 'SEN-07', summary: 'STR-02 Cable Tension: 3031 kN', value: 3031, unit: 'kN' },
      'NODE-Z5': { sensorId: 'SEN-08', summary: 'DIST-01 Expansion Joint: 18.3 mm', value: 18.3, unit: 'mm' },
      'NODE-Z6': { sensorId: 'SEN-09', summary: 'STR-03 Pier Tilt: 0.12 deg', value: 0.12, unit: 'deg' },
    };
    const baseMs = Date.now() - bridgeNodes.length * 4000;
    bridgeNodes.forEach((tpl, idx) => {
      const sample = seedSamples[tpl.node_id];
      const ts = new Date(baseMs + idx * 4000).toISOString();
      recordSingleMeshPacket({
        bridgeId: safeId,
        originNodeId: tpl.node_id,
        originSensorId: sample.sensorId,
        payloadSummary: sample.summary,
        payloadData: {
          bridge_id: safeId,
          node_id: tpl.node_id,
          sensor_id: sample.sensorId,
          value: sample.value,
          unit: sample.unit,
          status: 'NORMAL',
          ts,
        },
        timestamp: ts,
      });
    });

    insertMeshEvent({
      bridge_id: safeId,
      event_type: 'PACKET_VERIFIED',
      title: 'LoRaWAN Mesh Initialized',
      detail: 'Land Base Station (GW-BASE-01) online as Master. 6 bridge slave nodes joined IN865 band plan.',
      actor: 'Mesh Engine',
      created_at: new Date(baseMs - 1000).toISOString(),
    });
  }
}

function recordSingleMeshPacket(params: {
  bridgeId: string;
  originNodeId: string;
  originSensorId: string;
  payloadSummary: string;
  payloadData: Record<string, unknown>;
  timestamp?: string;
}): MeshPacketRecord | null {
  const safeId = normalizeBridgeId(params.bridgeId);
  const state = readState(safeId);
  if (!state) return null;
  const nodes = readNodes(safeId);
  const origin = nodes.find((n) => n.node_id === params.originNodeId && !n.is_base_station);
  if (!origin || !origin.online) return null;

  const nowIso = params.timestamp || new Date().toISOString();
  const nextSeq = origin.last_seq + 1;
  const canonicalPayload = JSON.stringify({
    seq: nextSeq,
    ...params.payloadData,
  });
  const checksum = computePacketChecksum(canonicalPayload);
  const checksumValid = verifyPacketChecksum(canonicalPayload, checksum);

  const isBuffered = !state.base_station_online || state.mode === 'FAILOVER' || state.mode === 'FLUSHING';
  const targetMasterId = isBuffered
    ? state.sub_master_id || state.active_master_id
    : BASE_STATION_NODE_ID;

  const hopPath = targetMasterId ? computeHopPath(origin.node_id, targetMasterId, nodes) : [origin.node_id];
  const jitterRssi = Number((origin.rssi_dbm + (Math.random() - 0.5) * 1.8).toFixed(1));
  const jitterSnr = Number((origin.snr_db + (Math.random() - 0.5) * 0.6).toFixed(1));
  const airtimeMs = estimateLoRaAirtimeMs(origin.spreading_factor, Buffer.byteLength(canonicalPayload, 'utf8'));
  const packetId = `PKT-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 5).toUpperCase()}`;

  const deliveryStatus: MeshPacketDeliveryStatus = !checksumValid
    ? 'DROPPED'
    : !targetMasterId
    ? 'DROPPED'
    : isBuffered
    ? 'BUFFERED'
    : 'DELIVERED_VERIFIED';

  const verificationStatus: MeshPacketVerificationStatus = checksumValid ? 'VERIFIED' : 'FAILED';
  const bufferedBy = deliveryStatus === 'BUFFERED' ? targetMasterId : null;
  const verifiedAt = deliveryStatus === 'DELIVERED_VERIFIED' ? nowIso : null;

  db.prepare(
    `INSERT INTO mesh_packets (
      packet_id, bridge_id, origin_sensor_id, origin_node_id, seq_num, hop_path_json,
      frequency_band, spreading_factor, rssi_dbm, snr_db, airtime_ms,
      payload_summary, payload_json, checksum_sha256,
      verification_status, delivery_status, buffered_by_node_id,
      created_at, flushed_at, verified_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
  ).run(
    packetId,
    safeId,
    params.originSensorId,
    origin.node_id,
    nextSeq,
    JSON.stringify(hopPath),
    `${LORAWAN_BAND_PLAN.region} · ${origin.frequency_mhz} MHz`,
    origin.spreading_factor,
    jitterRssi,
    jitterSnr,
    airtimeMs,
    params.payloadSummary,
    canonicalPayload,
    checksum,
    verificationStatus,
    deliveryStatus,
    bufferedBy,
    nowIso,
    verifiedAt
  );

  // Subtle realistic battery drift only down to 25% so long-running demos stay vivid
  const nextBattery = Number(Math.max(25, origin.battery_pct - 0.01).toFixed(2));
  const nextScore = computeElectionScore(origin.rssi_dbm, origin.snr_db, nextBattery);
  db.prepare(
    `UPDATE mesh_nodes SET last_seq = ?, packets_sent = packets_sent + 1, battery_pct = ?, election_score = ?, updated_at = ?
     WHERE bridge_id = ? AND node_id = ?`
  ).run(nextSeq, nextBattery, nextScore, nowIso, safeId, origin.node_id);

  if (deliveryStatus === 'BUFFERED') {
    db.prepare(
      `UPDATE mesh_state SET buffered_count = buffered_count + 1, updated_at = ? WHERE bridge_id = ?`
    ).run(nowIso, safeId);
    if (bufferedBy) {
      db.prepare(
        `UPDATE mesh_nodes SET packets_buffered = packets_buffered + 1, updated_at = ? WHERE bridge_id = ? AND node_id = ?`
      ).run(nowIso, safeId, bufferedBy);
    }
  } else if (deliveryStatus === 'DELIVERED_VERIFIED') {
    db.prepare(
      `UPDATE mesh_state SET total_delivered = total_delivered + 1, total_verified = total_verified + 1, updated_at = ? WHERE bridge_id = ?`
    ).run(nowIso, safeId);
  }

  return {
    packet_id: packetId,
    bridge_id: safeId,
    origin_sensor_id: params.originSensorId,
    origin_node_id: origin.node_id,
    seq_num: nextSeq,
    hop_path: hopPath,
    frequency_band: `${LORAWAN_BAND_PLAN.region} · ${origin.frequency_mhz} MHz`,
    spreading_factor: origin.spreading_factor,
    rssi_dbm: jitterRssi,
    snr_db: jitterSnr,
    airtime_ms: airtimeMs,
    payload_summary: params.payloadSummary,
    payload_json: canonicalPayload,
    checksum_sha256: checksum,
    verification_status: verificationStatus,
    delivery_status: deliveryStatus,
    buffered_by_node_id: bufferedBy,
    created_at: nowIso,
    flushed_at: null,
    verified_at: verifiedAt,
  };
}

export function emitMeshPacketsFromReadings(
  bridgeId: string,
  readings: TelemetryReading[],
  options: { broadcast?: boolean; maxPackets?: number } = {}
): MeshPacketRecord[] {
  const safeId = normalizeBridgeId(bridgeId);
  ensureMeshInitialized(safeId);
  if (!readings || readings.length === 0) return [];

  const maxPackets = options.maxPackets ?? 6;
  const byNode = new Map<string, TelemetryReading[]>();
  for (const r of readings) {
    const nodeId = SENSOR_TO_NODE_ID.get(r.sensor_id);
    if (!nodeId) continue;
    const list = byNode.get(nodeId) || [];
    list.push(r);
    byNode.set(nodeId, list);
  }

  const emitted: MeshPacketRecord[] = [];
  for (const [nodeId, list] of byNode.entries()) {
    if (emitted.length >= maxPackets) break;
    const primary = list[0];
    const summary = list
      .slice(0, 3)
      .map((r) => `${r.sensor_id}: ${r.calibrated_value} ${r.unit}`)
      .join(' · ');
    const pkt = recordSingleMeshPacket({
      bridgeId: safeId,
      originNodeId: nodeId,
      originSensorId: primary.sensor_id,
      payloadSummary: summary,
      payloadData: {
        bridge_id: safeId,
        node_id: nodeId,
        source_mode: primary.source_mode,
        readings: list.map((r) => ({
          sensor_id: r.sensor_id,
          value: r.calibrated_value,
          unit: r.unit,
          status: r.status,
        })),
        ts: primary.timestamp,
      },
      timestamp: primary.timestamp,
    });
    if (pkt) emitted.push(pkt);
  }

  pruneOldPackets(safeId);
  syncMeshToWorkspaceFiles(safeId);
  if (options.broadcast !== false && emitted.length > 0) {
    emitBroadcast(safeId, { recent_packets: emitted.map((p) => p.packet_id) });
  }
  return emitted;
}

export function sendTestMeshPacket(
  bridgeId: string,
  options: { sensorId?: string; nodeId?: string; summary?: string } = {}
): { packet: MeshPacketRecord; snapshot: MeshSnapshot } {
  const safeId = normalizeBridgeId(bridgeId);
  ensureMeshInitialized(safeId);
  const nodes = readNodes(safeId).filter((n) => !n.is_base_station && n.online);
  if (nodes.length === 0) {
    throw new Error('No online bridge slave nodes are available to transmit a test packet.');
  }

  let targetNode = options.nodeId ? nodes.find((n) => n.node_id === options.nodeId) : undefined;
  let targetSensorId = options.sensorId ? options.sensorId.trim() : undefined;

  if (!targetNode && targetSensorId) {
    const mapped = SENSOR_TO_NODE_ID.get(targetSensorId);
    targetNode = nodes.find((n) => n.node_id === mapped);
  }
  if (!targetNode) {
    targetNode = nodes[Math.floor(Math.random() * nodes.length)];
  }
  if (!targetSensorId || !SENSOR_REGISTRY.some((s) => s.sensor_id === targetSensorId)) {
    targetSensorId = targetNode.sensor_ids[0] || 'SEN-01';
  }
  const sensorDef = SENSOR_REGISTRY.find((s) => s.sensor_id === targetSensorId);
  const nowIso = new Date().toISOString();
  const sampleVal = sensorDef
    ? Number(((sensorDef.nominal_min + sensorDef.nominal_max) / 2).toFixed(2))
    : 24.5;
  const summary =
    (options.summary || '').trim().slice(0, 140) ||
    `Test probe · ${sensorDef?.alias || targetSensorId}: ${sampleVal} ${sensorDef?.unit || ''}`.trim();

  const packet = recordSingleMeshPacket({
    bridgeId: safeId,
    originNodeId: targetNode.node_id,
    originSensorId: targetSensorId!,
    payloadSummary: summary,
    payloadData: {
      bridge_id: safeId,
      node_id: targetNode.node_id,
      sensor_id: targetSensorId,
      probe: true,
      value: sampleVal,
      unit: sensorDef?.unit || '',
      ts: nowIso,
    },
    timestamp: nowIso,
  });

  if (!packet) {
    throw new Error('Unable to record test LoRaWAN packet.');
  }

  pruneOldPackets(safeId);
  syncMeshToWorkspaceFiles(safeId);
  emitBroadcast(safeId, { recent_packets: [packet.packet_id] });
  return { packet, snapshot: getMeshSnapshot(safeId) };
}

function updateNodeRadioForFault(bridgeId: string, faultCause: MeshFaultCause, nowIso: string) {
  const deltaMap: Record<MeshFaultCause, { rssi: number; snr: number; sfBoost: number }> = {
    NONE: { rssi: 0, snr: 0, sfBoost: 0 },
    BASE_POWER_LOSS: { rssi: -2, snr: -1, sfBoost: 1 },
    BACKHAUL_FIBER_CUT: { rssi: -1, snr: -0.5, sfBoost: 1 },
    MANUAL_DRILL: { rssi: -2, snr: -1, sfBoost: 1 },
    GATEWAY_UPLINK_CUT: { rssi: -6, snr: -2.5, sfBoost: 1 },
    STORM_ATTENUATION: { rssi: -16, snr: -6.5, sfBoost: 2 },
    RF_INTERFERENCE: { rssi: -20, snr: -9.0, sfBoost: 3 },
  };
  const d = deltaMap[faultCause] || deltaMap.NONE;
  const currentNodes = readNodes(bridgeId);
  const currentById = new Map(currentNodes.map((n) => [n.node_id, n]));
  const stmt = db.prepare(
    `UPDATE mesh_nodes SET rssi_dbm = ?, snr_db = ?, spreading_factor = ?, election_score = ?, updated_at = ?
     WHERE bridge_id = ? AND node_id = ?`
  );
  for (const tpl of MESH_NODE_TEMPLATES) {
    const cur = currentById.get(tpl.node_id);
    if (!cur) continue;
    const rssi = tpl.is_base_station ? tpl.rssi_dbm : Number(clamp(tpl.rssi_dbm + d.rssi, -122, -55).toFixed(1));
    const snr = tpl.is_base_station ? tpl.snr_db : Number(clamp(tpl.snr_db + d.snr, -14, 13).toFixed(1));
    const sf = tpl.is_base_station ? 7 : clamp(tpl.spreading_factor + d.sfBoost, 7, 12);
    const score = tpl.is_base_station ? 100 : computeElectionScore(rssi, snr, cur.battery_pct);
    stmt.run(rssi, snr, sf, score, nowIso, bridgeId, tpl.node_id);
  }
}

function applyNodeRoles(bridgeId: string, baseOnline: boolean, subMasterId: string | null, nowIso: string) {
  const nodes = readNodes(bridgeId);
  const stmt = db.prepare(
    `UPDATE mesh_nodes SET role = ?, online = ?, updated_at = ? WHERE bridge_id = ? AND node_id = ?`
  );
  for (const n of nodes) {
    if (n.is_base_station) {
      stmt.run(baseOnline ? 'MASTER' : 'OFFLINE', baseOnline ? 1 : 0, nowIso, bridgeId, n.node_id);
    } else if (!n.online) {
      stmt.run('OFFLINE', 0, nowIso, bridgeId, n.node_id);
    } else if (!baseOnline && subMasterId === n.node_id) {
      stmt.run('SUB_MASTER', 1, nowIso, bridgeId, n.node_id);
    } else {
      stmt.run('SLAVE', 1, nowIso, bridgeId, n.node_id);
    }
  }
}

function finishFlushToNormal(bridgeId: string, flushedCount: number, failedCount: number, fromSubMasterId: string | null, actor: string) {
  const nowIso = new Date().toISOString();
  const state = readState(bridgeId);
  if (!state || !state.base_station_online) return;

  // Drain any packets that arrived during the brief FLUSHING handover window so none are stranded in NORMAL mode
  const stragglers = db
    .prepare(`SELECT * FROM mesh_packets WHERE bridge_id = ? AND delivery_status = 'BUFFERED' ORDER BY created_at ASC`)
    .all(bridgeId) as any[];
  let extraFlushed = 0;
  let extraFailed = 0;
  if (stragglers.length > 0) {
    const updatePkt = db.prepare(
      `UPDATE mesh_packets
       SET delivery_status = ?, verification_status = ?, hop_path_json = ?, flushed_at = ?, verified_at = ?
       WHERE packet_id = ?`
    );
    for (const row of stragglers) {
      const valid = verifyPacketChecksum(row.payload_json, row.checksum_sha256);
      const hops: string[] = JSON.parse(row.hop_path_json || '[]');
      if (hops[hops.length - 1] !== BASE_STATION_NODE_ID) {
        hops.push(BASE_STATION_NODE_ID);
      }
      if (valid) {
        updatePkt.run('FLUSHED_VERIFIED', 'VERIFIED', JSON.stringify(hops), nowIso, nowIso, row.packet_id);
        extraFlushed += 1;
      } else {
        updatePkt.run('DROPPED', 'FAILED', JSON.stringify(hops), nowIso, nowIso, row.packet_id);
        extraFailed += 1;
      }
    }
    if (extraFlushed > 0) {
      db.prepare(
        `UPDATE mesh_state SET total_flushed = total_flushed + ?, total_verified = total_verified + ? WHERE bridge_id = ?`
      ).run(extraFlushed, extraFlushed, bridgeId);
    }
  }
  const totalFlushedNow = flushedCount + extraFlushed;
  const totalFailedNow = failedCount + extraFailed;

  updateNodeRadioForFault(bridgeId, 'NONE', nowIso);
  applyNodeRoles(bridgeId, true, null, nowIso);
  db.prepare(
    `UPDATE mesh_state
     SET mode = 'NORMAL', fault_cause = 'NONE',
         fault_detail = 'Nominal — all bridge slave nodes reporting to Land Base Station.',
         active_master_id = ?, sub_master_id = NULL,
         buffered_count = 0, last_flush_count = ?, last_flush_at = ?, updated_at = ?
     WHERE bridge_id = ?`
  ).run(BASE_STATION_NODE_ID, totalFlushedNow, nowIso, nowIso, bridgeId);

  recountBuffersAndTotals(bridgeId, nowIso);

  insertMeshEvent({
    bridge_id: bridgeId,
    event_type: 'FLUSH_COMPLETED',
    title: totalFlushedNow > 0 ? `Verified Flush Complete (${totalFlushedNow} packets)` : 'Base Station Restored as Master',
    detail:
      totalFlushedNow > 0
        ? `Re-verified ${totalFlushedNow} buffered SHA-256 packet${totalFlushedNow === 1 ? '' : 's'} from ${fromSubMasterId || 'Substitute Master'} to ${BASE_STATION_NODE_ID}${totalFailedNow > 0 ? ` (${totalFailedNow} failed verification)` : ' with 0 packet loss'}. Leadership returned to Land Base Station.`
        : `Land Base Station (${BASE_STATION_NODE_ID}) resumed as Master with no pending buffered packets. ${fromSubMasterId || 'Previous substitute master'} returned to Slave.`,
    actor,
    created_at: nowIso,
  });

  syncMeshToWorkspaceFiles(bridgeId);
  emitBroadcast(bridgeId, { flush_completed: true, flushed_count: totalFlushedNow });
}

export function setBaseStationStatus(
  bridgeId: string,
  online: boolean,
  options: {
    cause?: MeshFaultCause;
    detail?: string;
    actor?: string;
    immediateFlush?: boolean;
  } = {}
): MeshSnapshot {
  const safeId = normalizeBridgeId(bridgeId);
  ensureMeshInitialized(safeId);
  const state = readState(safeId)!;
  const nowIso = new Date().toISOString();
  const actor = options.actor || 'Operator';

  const pendingTimer = activeFlushTimers.get(safeId);
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    activeFlushTimers.delete(safeId);
  }

  if (!online) {
    const cause: MeshFaultCause =
      options.cause && VALID_FAULT_CAUSES.has(options.cause) && options.cause !== 'NONE'
        ? options.cause
        : 'MANUAL_DRILL';
    const detail = (options.detail || '').trim() || `${FAULT_CAUSE_LABELS[cause]} — bridge nodes switching to substitute-master buffering.`;

    updateNodeRadioForFault(safeId, cause, nowIso);
    const updatedNodes = readNodes(safeId);
    const election = electSubstituteMaster(updatedNodes, state.manual_sub_master_id, state.election_mode);
    const subMasterId = election.winnerId;

    applyNodeRoles(safeId, false, subMasterId, nowIso);
    db.prepare(
      `UPDATE mesh_state
       SET mode = 'FAILOVER', base_station_online = 0, fault_cause = ?, fault_detail = ?,
           active_master_id = ?, sub_master_id = ?, updated_at = ?
       WHERE bridge_id = ?`
    ).run(cause, detail, subMasterId || BASE_STATION_NODE_ID, subMasterId, nowIso, safeId);

    // If any packets were previously buffered on a different node, migrate them to the newly elected sub-master
    if (subMasterId) {
      db.prepare(
        `UPDATE mesh_packets SET buffered_by_node_id = ? WHERE bridge_id = ? AND delivery_status = 'BUFFERED'`
      ).run(subMasterId, safeId);
    }
    recountBuffersAndTotals(safeId, nowIso);

    const wasAlreadyOffline = !state.base_station_online && state.mode === 'FAILOVER';
    if (!wasAlreadyOffline || state.fault_cause !== cause) {
      insertMeshEvent({
        bridge_id: safeId,
        event_type: cause === 'STORM_ATTENUATION' ? 'WEATHER_FAULT' : 'BASE_CUTOFF',
        title: `Base Station Cut Off · ${FAULT_CAUSE_LABELS[cause]}`,
        detail,
        actor,
        score_snapshot: election.ranking.slice(0, 6),
        created_at: nowIso,
      });
    }

    if (subMasterId && (!wasAlreadyOffline || state.sub_master_id !== subMasterId)) {
      const winner = election.ranking.find((r) => r.node_id === subMasterId);
      insertMeshEvent({
        bridge_id: safeId,
        event_type: 'SUB_MASTER_ELECTED',
        title: `${subMasterId} Promoted to Substitute Master`,
        detail:
          election.reason === 'MANUAL'
            ? `Manual override kept ${subMasterId} as Substitute Master (score ${winner?.score ?? '—'}). All online slave nodes are rerouting packets into its buffer.`
            : `Auto-elected by highest composite signal + battery score (${winner?.score ?? '—'}, ${winner?.rssi_dbm ?? '—'} dBm, ${winner?.battery_pct ?? '—'}% battery).`,
        actor: election.reason === 'MANUAL' ? actor : 'Election Engine',
        score_snapshot: election.ranking.slice(0, 6),
        created_at: new Date(Date.now() + 5).toISOString(),
      });
    }

    syncMeshToWorkspaceFiles(safeId);
    emitBroadcast(safeId, { failover: true, sub_master_id: subMasterId });
    return getMeshSnapshot(safeId);
  }

  // Reconnecting / patching the Land Base Station
  const prevSubMaster = state.sub_master_id;
  const bufferedRows = db
    .prepare(
      `SELECT * FROM mesh_packets WHERE bridge_id = ? AND delivery_status = 'BUFFERED' ORDER BY created_at ASC`
    )
    .all(safeId) as any[];

  let flushedCount = 0;
  let failedCount = 0;
  const flushedIds: string[] = [];

  const updatePkt = db.prepare(
    `UPDATE mesh_packets
     SET delivery_status = ?, verification_status = ?, hop_path_json = ?, flushed_at = ?, verified_at = ?
     WHERE packet_id = ?`
  );

  for (const row of bufferedRows) {
    const valid = verifyPacketChecksum(row.payload_json, row.checksum_sha256);
    const hops: string[] = JSON.parse(row.hop_path_json || '[]');
    if (hops[hops.length - 1] !== BASE_STATION_NODE_ID) {
      hops.push(BASE_STATION_NODE_ID);
    }
    if (valid) {
      updatePkt.run('FLUSHED_VERIFIED', 'VERIFIED', JSON.stringify(hops), nowIso, nowIso, row.packet_id);
      flushedCount += 1;
      flushedIds.push(row.packet_id);
    } else {
      updatePkt.run('DROPPED', 'FAILED', JSON.stringify(hops), nowIso, nowIso, row.packet_id);
      failedCount += 1;
    }
  }

  if (flushedCount > 0) {
    db.prepare(
      `UPDATE mesh_state
       SET total_flushed = total_flushed + ?, total_verified = total_verified + ?,
           last_flush_count = ?, last_flush_at = ?, updated_at = ?
       WHERE bridge_id = ?`
    ).run(flushedCount, flushedCount, flushedCount, nowIso, nowIso, safeId);
  }

  insertMeshEvent({
    bridge_id: safeId,
    event_type: 'BASE_RECONNECTED',
    title: 'Land Base Station Reconnected',
    detail:
      flushedCount > 0
        ? `Uplink to ${BASE_STATION_NODE_ID} patched. Flushing ${flushedCount} buffered packet${flushedCount === 1 ? '' : 's'} from ${prevSubMaster || 'Substitute Master'} for SHA-256 verification.`
        : `Uplink to ${BASE_STATION_NODE_ID} patched. Restoring Master role.`,
    actor,
    created_at: nowIso,
  });

  if (options.immediateFlush || flushedCount === 0) {
    db.prepare(`UPDATE mesh_state SET base_station_online = 1, updated_at = ? WHERE bridge_id = ?`).run(nowIso, safeId);
    finishFlushToNormal(safeId, flushedCount, failedCount, prevSubMaster, actor);
    return getMeshSnapshot(safeId);
  }

  // Brief visible FLUSHING state so the 3D viewport displays the cyan burst before handing Master back
  db.prepare(
    `UPDATE mesh_state
     SET mode = 'FLUSHING', base_station_online = 1,
         fault_detail = ?, active_master_id = ?, buffered_count = 0, updated_at = ?
     WHERE bridge_id = ?`
  ).run(
    `Flushing ${flushedCount} buffered packet${flushedCount === 1 ? '' : 's'} from ${prevSubMaster || 'Substitute Master'} to ${BASE_STATION_NODE_ID}…`,
    BASE_STATION_NODE_ID,
    nowIso,
    safeId
  );

  // Temporarily show base station online as MASTER while sub-master completes handover
  db.prepare(`UPDATE mesh_nodes SET role = 'MASTER', online = 1, updated_at = ? WHERE bridge_id = ? AND node_id = ?`).run(
    nowIso,
    safeId,
    BASE_STATION_NODE_ID
  );

  recountBuffersAndTotals(safeId, nowIso);
  syncMeshToWorkspaceFiles(safeId);
  emitBroadcast(safeId, {
    flushing: true,
    from_sub_master_id: prevSubMaster,
    flush_count: flushedCount,
    flush_packet_ids: flushedIds.slice(0, 24),
  });

  const timer = setTimeout(() => {
    activeFlushTimers.delete(safeId);
    finishFlushToNormal(safeId, flushedCount, failedCount, prevSubMaster, actor);
  }, 2400);
  if (typeof timer.unref === 'function') timer.unref();
  activeFlushTimers.set(safeId, timer);

  return getMeshSnapshot(safeId);
}

export function setSubstituteMasterOverride(
  bridgeId: string,
  nodeId: string | null,
  actor = 'Operator'
): MeshSnapshot {
  const safeId = normalizeBridgeId(bridgeId);
  ensureMeshInitialized(safeId);
  const state = readState(safeId)!;
  const nodes = readNodes(safeId);
  const nowIso = new Date().toISOString();

  if (nodeId === null || nodeId === '' || nodeId === 'AUTO') {
    let nextSubMaster = state.sub_master_id;
    const election = electSubstituteMaster(nodes, null, 'AUTO');
    if (!state.base_station_online) {
      nextSubMaster = election.winnerId;
      applyNodeRoles(safeId, false, nextSubMaster, nowIso);
      if (nextSubMaster) {
        db.prepare(
          `UPDATE mesh_packets SET buffered_by_node_id = ? WHERE bridge_id = ? AND delivery_status = 'BUFFERED'`
        ).run(nextSubMaster, safeId);
      }
    }
    db.prepare(
      `UPDATE mesh_state SET election_mode = 'AUTO', manual_sub_master_id = NULL, sub_master_id = ?, active_master_id = ?, updated_at = ?
       WHERE bridge_id = ?`
    ).run(
      !state.base_station_online ? nextSubMaster : null,
      !state.base_station_online && nextSubMaster ? nextSubMaster : BASE_STATION_NODE_ID,
      nowIso,
      safeId
    );
    recountBuffersAndTotals(safeId, nowIso);
    insertMeshEvent({
      bridge_id: safeId,
      event_type: 'AUTO_MODE_RESTORED',
      title: 'Automatic Election Restored',
      detail: !state.base_station_online
        ? `Election returned to Auto (signal 60% + battery 40%). Active Substitute Master: ${nextSubMaster || 'None'}.`
        : 'Election returned to Auto (signal 60% + battery 40%) for the next failover.',
      actor,
      score_snapshot: election.ranking.slice(0, 6),
      created_at: nowIso,
    });
    syncMeshToWorkspaceFiles(safeId);
    emitBroadcast(safeId);
    return getMeshSnapshot(safeId);
  }

  const target = nodes.find((n) => n.node_id === nodeId && !n.is_base_station);
  if (!target) {
    throw new Error(`Unknown bridge node "${nodeId}". Choose NODE-Z1 through NODE-Z6.`);
  }
  if (!target.online) {
    throw new Error(`Node ${nodeId} is currently offline and cannot act as Substitute Master.`);
  }

  const inFailover = !state.base_station_online;
  db.prepare(
    `UPDATE mesh_state
     SET election_mode = 'MANUAL', manual_sub_master_id = ?,
         sub_master_id = ?, active_master_id = ?, updated_at = ?
     WHERE bridge_id = ?`
  ).run(
    target.node_id,
    inFailover ? target.node_id : null,
    inFailover ? target.node_id : BASE_STATION_NODE_ID,
    nowIso,
    safeId
  );

  if (inFailover) {
    applyNodeRoles(safeId, false, target.node_id, nowIso);
    db.prepare(
      `UPDATE mesh_packets SET buffered_by_node_id = ? WHERE bridge_id = ? AND delivery_status = 'BUFFERED'`
    ).run(target.node_id, safeId);
  }
  const counts = recountBuffersAndTotals(safeId, nowIso);

  insertMeshEvent({
    bridge_id: safeId,
    event_type: 'MANUAL_OVERRIDE',
    title: inFailover
      ? `Manual Handover to ${target.node_id}`
      : `Preferred Substitute Master Set: ${target.node_id}`,
    detail: inFailover
      ? `Operator promoted ${target.node_id} (${target.label}) to Substitute Master${counts.buffered > 0 ? ` and transferred ${counts.buffered} buffered packet${counts.buffered === 1 ? '' : 's'}` : ''}.`
      : `Operator pinned ${target.node_id} (${target.label}) to take over automatically if the Land Base Station drops.`,
    actor,
    created_at: nowIso,
  });

  syncMeshToWorkspaceFiles(safeId);
  emitBroadcast(safeId, { sub_master_id: inFailover ? target.node_id : null });
  return getMeshSnapshot(safeId);
}

export function setWeatherAutoFailover(bridgeId: string, enabled: boolean): MeshSnapshot {
  const safeId = normalizeBridgeId(bridgeId);
  ensureMeshInitialized(safeId);
  const nowIso = new Date().toISOString();
  db.prepare(`UPDATE mesh_state SET weather_auto_failover = ?, updated_at = ? WHERE bridge_id = ?`).run(
    enabled ? 1 : 0,
    nowIso,
    safeId
  );
  syncMeshToWorkspaceFiles(safeId);
  emitBroadcast(safeId);
  return getMeshSnapshot(safeId);
}

export function applyScenarioToMesh(bridgeId: string, scenarioId: string): MeshSnapshot | null {
  const safeId = normalizeBridgeId(bridgeId);
  ensureMeshInitialized(safeId);
  const state = readState(safeId)!;
  const nowIso = new Date().toISOString();

  if (scenarioId === 'communication-failure') {
    if (!state.weather_auto_failover) return null;
    if (state.base_station_online) {
      return setBaseStationStatus(safeId, false, {
        cause: 'GATEWAY_UPLINK_CUT',
        detail: 'Communication Failure scenario severed the uplink to Land Base Station (GW-BASE-01).',
        actor: 'Scenario Engine',
      });
    }
    return null;
  }

  if (scenarioId === 'coastal-cyclone' || scenarioId === 'monsoon-runoff') {
    const label = scenarioId === 'coastal-cyclone' ? 'Coastal Cyclone' : 'Monsoon Runoff';
    if (!state.weather_auto_failover) {
      updateNodeRadioForFault(safeId, 'STORM_ATTENUATION', nowIso);
      emitBroadcast(safeId);
      return getMeshSnapshot(safeId);
    }
    if (state.base_station_online) {
      return setBaseStationStatus(safeId, false, {
        cause: 'STORM_ATTENUATION',
        detail: `${label} scenario degraded LoRaWAN SNR/RSSI below link margin; automatic failover activated.`,
        actor: 'Weather Auto-Failover',
      });
    }
    return null;
  }

  if (scenarioId === 'normal-operation') {
    const isScenarioFault =
      state.fault_cause === 'STORM_ATTENUATION' || state.fault_cause === 'GATEWAY_UPLINK_CUT';
    if (state.weather_auto_failover && !state.base_station_online && isScenarioFault) {
      return setBaseStationStatus(safeId, true, {
        actor: 'Weather Auto-Recovery',
      });
    }
    if (state.base_station_online && state.mode === 'NORMAL') {
      updateNodeRadioForFault(safeId, 'NONE', nowIso);
      emitBroadcast(safeId);
    }
  }

  return null;
}

export function getMeshSnapshot(
  bridgeId: string,
  options: { packetLimit?: number; eventLimit?: number } = {}
): MeshSnapshot {
  const safeId = normalizeBridgeId(bridgeId);
  ensureMeshInitialized(safeId);
  const packetLimit = clamp(options.packetLimit ?? 50, 1, 200);
  const eventLimit = clamp(options.eventLimit ?? 40, 1, 120);

  const state = readState(safeId)!;
  const nodes = readNodes(safeId);
  const packetRows = db
    .prepare(`SELECT * FROM mesh_packets WHERE bridge_id = ? ORDER BY created_at DESC LIMIT ?`)
    .all(safeId, packetLimit);
  const eventRows = db
    .prepare(`SELECT * FROM mesh_events WHERE bridge_id = ? ORDER BY created_at DESC LIMIT ?`)
    .all(safeId, eventLimit);

  return {
    bridge_id: safeId,
    state,
    nodes,
    packets: packetRows.map(mapPacketRow),
    events: eventRows.map(mapEventRow),
    band_plan: { ...LORAWAN_BAND_PLAN },
  };
}

export function verifyStoredMeshPacket(packetId: string): {
  ok: boolean;
  packet?: MeshPacketRecord;
  checksum_valid?: boolean;
  error?: string;
} {
  const trimmed = String(packetId || '').trim().slice(0, 80);
  if (!trimmed) return { ok: false, error: 'packet_id is required.' };
  const row = db.prepare(`SELECT * FROM mesh_packets WHERE packet_id = ?`).get(trimmed) as any;
  if (!row) return { ok: false, error: 'Packet not found.' };
  const packet = mapPacketRow(row);
  const checksum_valid = verifyPacketChecksum(packet.payload_json, packet.checksum_sha256);
  return { ok: true, packet, checksum_valid };
}

function writeJsonAtomic(filePath: string, data: unknown) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function syncMeshToWorkspaceFiles(bridgeId?: string): void {
  try {
    const bridges = bridgeId
      ? [normalizeBridgeId(bridgeId)]
      : BRIDGE_MODELS.map((b) => b.bridge_id);
    for (const id of bridges) {
      const snap = getMeshSnapshot(id, { packetLimit: 60, eventLimit: 40 });
      const dir = path.join(SYNC_ROOT_DIR, 'network', id);
      writeJsonAtomic(path.join(dir, 'topology.json'), {
        synced_at: new Date().toISOString(),
        bridge_id: id,
        band_plan: snap.band_plan,
        state: snap.state,
        nodes: snap.nodes,
      });
      writeJsonAtomic(path.join(dir, 'packets.json'), {
        synced_at: new Date().toISOString(),
        bridge_id: id,
        count: snap.packets.length,
        packets: snap.packets,
      });
      writeJsonAtomic(path.join(dir, 'events.json'), {
        synced_at: new Date().toISOString(),
        bridge_id: id,
        count: snap.events.length,
        events: snap.events,
      });
    }
  } catch {
    // non-fatal on read-only FS
  }
}

export function initMeshForAllBridges(): void {
  for (const bridge of BRIDGE_MODELS) {
    ensureMeshInitialized(bridge.bridge_id);
  }
  syncMeshToWorkspaceFiles();
}

export function clearPendingMeshTimers(): void {
  for (const timer of activeFlushTimers.values()) {
    clearTimeout(timer);
  }
  activeFlushTimers.clear();
}
