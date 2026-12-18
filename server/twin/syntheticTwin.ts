// Simulated 5-node multi-node bridge network + ML-assisted predictions.
//
// Data: replays data/processed/twin_demo_corpus.json — clean 60x12 windows carved from the
// verified CALIBRATED_SYNTH parquet (the same data the 91-input model was validated on).
// This is SIMULATED data (not real hardware); the ML is the real exported model served by
// ml_engine/window_service.py (91 inputs -> 6 classes), exactly as in evaluate_ml.
//
// Emits on /api/stream (public): 'twin.telemetry' (per-row 12-channel + mesh snapshot),
// 'ml_bridge' (window prediction + confidence + latency), and mesh.failover/mesh.restore
// (from mesh.ts when the twin drives a cutoff/restore). Non-invasive: never writes to
// telemetry_readings/alerts, so existing alerts/routing/ingest are untouched.
//
// Flag: 'twin_simulated_network' (default on). Off -> twin stops, no twin events,
// /api/twin/control returns 503 (current behavior restored).
import { spawn, type ChildProcess } from 'child_process';
import path from 'path';
import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { broadcastSse } from '../pipeline.ts';
import * as mesh from '../platform/mesh.ts';
import { getFlag, setFlag } from '../platform/store.ts';
import { db } from '../db.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CORPUS_PATH = path.join(ROOT, 'data', 'processed', 'twin_demo_corpus.json');
const WINDOW_SERVICE = path.join(ROOT, 'ml_engine', 'window_service.py');
const ML_PORT = Number(process.env.TWIN_ML_PORT || 8104);
const ML_URL = process.env.TWIN_ML_URL || `http://127.0.0.1:${ML_PORT}`;
const BRIDGE_ID = 'BRG-GODAVARI-01';
const STAT_WINDOW = 60;
const DEFAULT_TICK_MS = Number(process.env.TWIN_TICK_MS || 250);

const FEATURES = [
  'temp_c', 'humidity_rh', 'rain_moisture', 'accel_x', 'accel_y', 'accel_z',
  'cable_tension_kn', 'expansion_mm', 'pier_tilt_arcsec', 'traffic_load',
  'rain_rate_mm_hr', 'gateway_heartbeat',
] as const;

const CLASS_NAMES = [
  'NORMAL', 'SINGLE_SENSOR_FAULT', 'THERMAL_EXPANSION_DRIFT',
  'CABLE_OVERLOAD', 'JOINT_LOCKUP', 'MASTER_NODE_CUTOFF',
] as const;

const MASTER_NODE = 'NODE-Z5-BASE';
const CANDIDATE_NODES = ['NODE-Z1-NORTH', 'NODE-Z4-PYLON'];

interface Corpus {
  features: string[];
  class_names: string[];
  windows_by_class: Record<string, number[][][]>;
}

type ScenarioId =
  | 'normal' | 'single-sensor-fault' | 'thermal-expansion-drift'
  | 'cable-overload' | 'joint-lockup' | 'master-node-cutoff'
  | 'mixed' | 'default' | 'combined-traffic-structural';

const SCENARIO_CLASSES: Record<ScenarioId, number[]> = {
  normal: [0],
  'single-sensor-fault': [1],
  'thermal-expansion-drift': [2],
  'cable-overload': [3],
  'joint-lockup': [4],
  'master-node-cutoff': [5],
  'combined-traffic-structural': [3, 4, 2, 5],
  mixed: [0, 0, 3, 0, 4, 0, 0, 1, 0, 2, 0, 5],
  default: [0, 0, 3, 0, 4, 0, 0, 1, 0, 2, 0, 5],
};

const CLASS_TO_SCENARIO: Record<number, ScenarioId> = {
  0: 'normal', 1: 'single-sensor-fault', 2: 'thermal-expansion-drift',
  3: 'cable-overload', 4: 'joint-lockup', 5: 'master-node-cutoff',
};
const SCENARIO_TO_CLASS: Record<string, number> = Object.fromEntries(
  Object.entries(CLASS_TO_SCENARIO).map(([c, s]) => [s, Number(c)]),
);

// ---- state ----
let corpus: Corpus | null = null;
let running = false;
let scenario: ScenarioId = 'mixed';
let tickCount = 0;
let ring: number[][] = [];          // last <=60 rows (60 x 12)
let queue: number[][] = [];         // rows not yet emitted
let windowClassIdx = 0;
let cursorByClass: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
let lastMl: Record<string, unknown> | null = null;
let seededMl: Record<string, unknown> | null = null;
let failoverActive = false;
let mlSource: 'spawned' | 'external' | 'none' = 'none';
let mlReady = false;
let mlChild: ChildProcess | null = null;
let tickTimer: NodeJS.Timeout | null = null;
let mlLatenciesMs: number[] = [];
let startedAt = 0;

// ---- corpus ----
function loadCorpus(): boolean {
  try {
    const raw = JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as Corpus;
    const ok = raw && raw.windows_by_class &&
      Object.keys(raw.windows_by_class).every((k) => (raw.windows_by_class[k]?.length || 0) > 0);
    if (!ok) { console.warn('[twin] corpus malformed'); return false; }
    corpus = raw;
    return true;
  } catch (e) {
    console.warn('[twin] could not load corpus:', (e as Error).message);
    return false;
  }
}
function pickWindow(c: number): number[][] {
  const wins = corpus!.windows_by_class[String(c)];
  const idx = cursorByClass[c] ?? 0;
  cursorByClass[c] = (idx + 1) % wins.length;
  return wins[idx];
}

function scenarioClasses(s: ScenarioId): number[] {
  return SCENARIO_CLASSES[s] || SCENARIO_CLASSES.default;
}

function pushWindow(c: number): void {
  const win = pickWindow(c);
  for (const row of win) queue.push(row);
}

// ---- ML inference service ----
async function mlHealthy(): Promise<boolean> {
  try {
    const r = await fetch(`${ML_URL}/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}

// Prefer an ML venv created at build time (.venv with only light deps), then
// TWIN_ML_PYTHON, then system python3. Keeps the window service able to import
// numpy/onnxruntime/pandas without requiring the full training stack.
function resolveMlPython(): string {
  if (process.env.TWIN_ML_PYTHON) return process.env.TWIN_ML_PYTHON;
  const candidates = process.platform === 'win32'
    ? [path.join(ROOT, '.venv', 'Scripts', 'python.exe'), path.join(ROOT, '.venv', 'bin', 'python3')]
    : [path.join(ROOT, '.venv', 'bin', 'python3'), path.join(ROOT, '.venv', 'bin', 'python')];
  for (const c of candidates) { try { if (existsSync(c)) return c; } catch { /* ignore */ } }
  return 'python3';
}

async function ensureMlService(): Promise<void> {
  if (mlReady && await mlHealthy()) { mlSource = process.env.TWIN_ML_URL ? 'external' : 'spawned'; return; }
  // external configured and healthy?
  if (process.env.TWIN_ML_URL && await mlHealthy()) { mlReady = true; mlSource = 'external'; return; }
  // spawn our own child
  if (!mlChild) {
    const python = resolveMlPython();
    try {
      mlChild = spawn(python, [WINDOW_SERVICE], {
        cwd: ROOT,
        env: { ...process.env, WINDOW_SERVICE_PORT: String(ML_PORT) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      mlChild.stdout?.on('data', (d) => process.stdout.write(`[twin-ml] ${d}`));
      mlChild.stderr?.on('data', (d) => process.stderr.write(`[twin-ml] ${d}`));
      mlChild.on('exit', () => { mlReady = false; mlSource = 'none'; });
    } catch (e) {
      console.warn('[twin] failed to spawn window_service:', (e as Error).message);
      mlChild = null;
    }
  }
  // wait for health
  for (let i = 0; i < 40; i++) {
    if (await mlHealthy()) { mlReady = true; mlSource = 'spawned'; return; }
    await new Promise((r) => setTimeout(r, 250));
  }
  console.warn('[twin] window_service not healthy; using heuristic fallback');
  mlReady = false;
}

async function predictWindow(rows: number[][]): Promise<Record<string, unknown> | null> {
  // Keep readiness flags in sync with live ML state (external if healthy, else spawned child).
  if (!mlReady) {
    if (process.env.TWIN_ML_URL && await mlHealthy()) { mlReady = true; mlSource = 'external'; }
    else if (mlChild) { mlReady = true; mlSource = 'spawned'; }
    else if (!mlChild) await ensureMlService();
  }
  if (!mlReady && !(await mlHealthy())) return heuristicPredict(rows);
  try {
    const t0 = Date.now();
    const r = await fetch(`${ML_URL}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ window: [rows] }),
      signal: AbortSignal.timeout(Number(process.env.TWIN_ML_PREDICT_TIMEOUT || 15000)),
    });
    if (!r.ok) throw new Error(`predict ${r.status}`);
    const data = (await r.json()) as { results?: Record<string, unknown>[] };
    const pred = data.results?.[0];
    if (!pred) return heuristicPredict(rows);
    const latency = Date.now() - t0;
    mlLatenciesMs.push(latency);
    if (mlLatenciesMs.length > 60) mlLatenciesMs.shift();
    if (pred) {
      mlReady = true;
      mlSource = (process.env.TWIN_ML_URL && await mlHealthy()) ? 'external' : (mlChild ? 'spawned' : mlSource);
    }
    return {
      prediction: pred.prediction,
      class_id: pred.class_id,
      confidence: pred.confidence,
      probabilities: pred.probabilities,
      latency_ms: latency,
      model: 'fault_classifier.onnx (91 inputs)',
      window_rows: rows.length,
    };
  } catch (e) {
    console.warn('[twin] predict failed, fallback:', (e as Error).message);
    return heuristicPredict(rows);
  }
}

function heuristicPredict(rows: number[][]): Record<string, unknown> {
  const tail = rows.slice(-20);
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
  const azRms = Math.sqrt(mean(tail.map((r) => Number(r[5]) ** 2)));
  const tension = mean(rows.map((r) => Number(r[6])));
  const expansion = mean(rows.map((r) => Number(r[7])));
  const temp = mean(rows.map((r) => Number(r[0])));
  let cls = 0;
  if (failoverActive) cls = 5;
  else if (azRms > 1.5) cls = 4;
  else if (tension > 4200) cls = 3;
  else if (expansion > 38) cls = 2;
  else if (temp > 45) cls = 1;
  return {
    prediction: CLASS_NAMES[cls], class_id: cls, confidence: 0.6,
    probabilities: CLASS_NAMES.map((_, i) => (i === cls ? 0.6 : 0.1)),
    latency_ms: 0, model: 'heuristic-fallback (ml-service unavailable)',
    window_rows: rows.length, fallback: true,
  };
}

// ---- mesh ----
function beaconNodes(): void {
  if (failoverActive) {
    // master (Z5) stays offline; keep candidates + others alive
  }
  for (const n of mesh.listNodes()) {
    if (n.node_id === MASTER_NODE && failoverActive) continue;
    const patch: { cellular_up: number; battery_pct: number; rssi: number } = { cellular_up: 1, battery_pct: 90, rssi: -60 };
    if (CANDIDATE_NODES.includes(n.node_id)) {
      patch.battery_pct = 93 + (tickCount % 3);
      patch.rssi = -55 - (tickCount % 4);
    } else if (n.node_id === MASTER_NODE) {
      patch.battery_pct = 96; patch.rssi = -50;
    }
    mesh.recordBeacon(n.node_id, patch);
  }
}

function meshSnapshot() {
  const state = mesh.getMeshState();
  const nodes = mesh.listNodes().map((n) => {
    const age = n.last_beacon_at ? Math.round((Date.now() - new Date(n.last_beacon_at).getTime()) / 1000) : null;
    return {
      node_id: n.node_id, zone_id: n.zone_id, role: n.role,
      gateway_capable: !!n.gateway_capable,
      sensors: n.sensors.split(',').filter(Boolean),
      cellular_up: !!n.cellular_up, battery_pct: n.battery_pct, rssi: n.rssi,
      last_beacon_at: n.last_beacon_at, beacon_age_seconds: age,
    };
  });
  return {
    current_epoch: state.current_epoch,
    active_substitute: state.active_substitute,
    master_id: state.master_id,
    nodes,
  };
}

function logEvent(kind: string, payload: unknown) {
  try {
    db.prepare('INSERT INTO twin_events (id, kind, payload_json, created_at) VALUES (?, ?, ?, ?)').run(
      `${Date.now()}-${Math.floor(Math.random() * 1e6)}`, kind, JSON.stringify(payload), new Date().toISOString()
    );
  } catch { /* non-fatal */ }
}

// ---- tick ----
function ensureQueue(): void {
  if (queue.length > 0) return;
  const classes = scenarioClasses(scenario);
  const c = classes[windowClassIdx % classes.length];
  windowClassIdx += 1;
  pushWindow(c);
}

async function tick(): Promise<void> {
  if (!running) return;
  tickCount += 1;
  try {
    beaconNodes();
    ensureQueue();
    const row = queue.shift()!;
    ring.push(row);
    if (ring.length > STAT_WINDOW) ring.shift();

    let ml = lastMl;
    if (ring.length >= STAT_WINDOW) {
      ml = await predictWindow(ring.slice(-STAT_WINDOW));
      if (ml) { seededMl = null; lastMl = ml; }
    } else if (seededMl) {
      ml = seededMl;
    }
    if (ml) {
      broadcastSse('ml_bridge', { ...ml, tick: tickCount, scenario, is_simulated: true, ts: new Date().toISOString() });
    }
    broadcastSse('twin.telemetry', {
      bridge_id: BRIDGE_ID, tick: tickCount, row, features: FEATURES,
      mesh: meshSnapshot(), scenario, current_label: CLASS_NAMES[cursorLabel()],
      is_simulated: true, ts: new Date().toISOString(),
    });
  } catch (e) {
    console.warn('[twin] tick error:', (e as Error).message);
  }
}

function cursorLabel(): number {
  const classes = scenarioClasses(scenario);
  return classes[Math.max(0, windowClassIdx - 1) % classes.length] ?? 0;
}

async function seedWithClass(c: number): Promise<void> {
  const win = pickWindow(c);
  ring = win.map((r) => r.slice());
  queue = [];
  windowClassIdx = scenarioClasses(scenario).indexOf(c);
  if (windowClassIdx < 0) windowClassIdx = 0;
  const pred = await predictWindow(ring);
        if (pred) { lastMl = pred; seededMl = pred; broadcastSse('ml_bridge', { ...pred, tick: tickCount, scenario, seeded: true, is_simulated: true, ts: new Date().toISOString() }); }
        if (pred && !(pred as { fallback?: boolean }).fallback) {
          mlReady = true;
          mlSource = (process.env.TWIN_ML_URL && await mlHealthy()) ? 'external' : (mlChild ? 'spawned' : mlSource);
        }
}

// ---- lifecycle ----
export async function startTwin(): Promise<{ ok: boolean; error?: string }> {
  if (running) return { ok: true };
  if (!loadCorpus()) return { ok: false, error: 'demo corpus not found/invalid' };
  running = true;
  startedAt = Date.now();
  windowClassIdx = 0;
  scenario = 'mixed';
  ring = [];
  queue = [];
  lastMl = null; seededMl = null;
  await ensureMlService();
  // seed with a NORMAL window so the twin reports a valid prediction immediately
  const normalWin = pickWindow(0);
  ring = normalWin.map((r) => r.slice());
  const pred = await predictWindow(ring);
  if (pred) { lastMl = pred; seededMl = pred; }
  tickTimer = setInterval(() => { void tick(); }, DEFAULT_TICK_MS);
  void tick();
  console.log(`[twin] simulated 5-node network started (tick ${DEFAULT_TICK_MS}ms, ml=${mlSource})`);
  return { ok: true };
}

export function stopTwin(): void {
  running = false;
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (mlChild) { try { mlChild.kill(); } catch { /* ignore */ } mlChild = null; }
  mlReady = false; mlSource = 'none';
  console.log('[twin] simulated network stopped');
}

export function isTwinRunning(): boolean { return running; }

// ---- controls ----
export async function handleTwinControl(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const action = String(body.action || '');
  const runtimeToggle = action === 'enable' || action === 'disable' || action === 'start' || action === 'stop';
  if (!getFlag('twin_simulated_network') && !runtimeToggle) {
    return { error: 'twin_simulated_network is disabled', enabled: false };
  }
  switch (action) {
    case 'enable': {
      setFlag('twin_simulated_network', true);
      const r = await startTwin();
      return { ok: r.ok, enabled: true, status: getTwinStatus() };
    }
    case 'disable': {
      stopTwin();
      setFlag('twin_simulated_network', false);
      return { ok: true, enabled: false, status: getTwinStatus() };
    }
    case 'start': {
      if (!getFlag('twin_simulated_network')) return { error: 'enable twin_simulated_network first' };
      const r = await startTwin();
      return { ok: r.ok, status: getTwinStatus() };
    }
    case 'stop': {
      stopTwin();
      return { ok: true, enabled: getFlag('twin_simulated_network'), status: getTwinStatus() };
    }
    case 'set-scenario': {
      const s = String(body.scenario || 'mixed') as ScenarioId;
      if (!SCENARIO_CLASSES[s]) return { error: `unknown scenario: ${s}` };
      scenario = s;
      if (s === 'mixed' || s === 'default' || s === 'combined-traffic-structural') {
        scenario = s;
        ring = pickWindow(0).map((r) => r.slice());
        queue = [];
        const pred = await predictWindow(ring);
        if (pred) { lastMl = pred; seededMl = pred; }
        broadcastSse('ml_bridge', { ...lastMl, tick: tickCount, scenario, seeded: true, is_simulated: true, ts: new Date().toISOString() });
      } else {
        scenario = s;
        await seedWithClass(SCENARIO_TO_CLASS[s]);
      }
      logEvent('scenario_change', { scenario, tick: tickCount });
      broadcastSse('twin.scenario', { scenario, tick: tickCount, is_simulated: true });
      return { ok: true, scenario, status: getTwinStatus() };
    }
    case 'simulate-cutoff': {
      if (failoverActive) return { ok: false, error: 'failover already active' };
      failoverActive = true;
      const res = await mesh.simulateMasterCutoff();
      const elected = await Promise.resolve(res);
      logEvent('master_cutoff', elected);
      broadcastSse('twin.cutoff', { elected, tick: tickCount, scenario, is_simulated: true });
      return { ok: true, failover_active: true, result: elected, status: getTwinStatus() };
    }
    case 'restore-master': {
      failoverActive = false;
      mesh.recordBeacon(MASTER_NODE, { cellular_up: 1, battery_pct: 96, rssi: -50 });
      const res = await mesh.restoreMaster();
      logEvent('master_restore', res);
      broadcastSse('twin.restore', { ...res, tick: tickCount, is_simulated: true });
      return { ok: true, failover_active: false, result: res, status: getTwinStatus() };
    }
    case 'inject-fault': {
      const c = Number(body.class ?? 3);
      const scenarioId = CLASS_TO_SCENARIO[c] || 'cable-overload';
      scenario = scenarioId;
      await seedWithClass(c);
      logEvent('inject_fault', { class: c, scenario: scenarioId });
      return { ok: true, class: c, scenario: scenarioId, status: getTwinStatus() };
    }
    case 'reset': {
      scenario = 'mixed'; windowClassIdx = 0; failoverActive = false;
      ring = pickWindow(0).map((r) => r.slice());
      queue = [];
      const pred = await predictWindow(ring);
      if (pred) { lastMl = pred; seededMl = pred; }
      logEvent('reset', {});
      return { ok: true, scenario, status: getTwinStatus() };
    }
    default:
      return { error: `unknown action: ${action}` };
  }
}

export function getTwinStatus() {
  const sorted = [...mlLatenciesMs].sort((a, b) => a - b);
  const p50 = sorted.length ? sorted[Math.floor(sorted.length * 0.5)] : 0;
  return {
    enabled: getFlag('twin_simulated_network'),
    running,
    scenario,
    tick: tickCount,
    failover_active: failoverActive,
    ml: {
      source: mlSource,
      ready: mlReady,
      last: lastMl,
      latency_p50_ms: p50,
      fallback: Boolean(lastMl && (lastMl as { fallback?: boolean }).fallback),
    },
    mesh: {
      current_epoch: mesh.getMeshState().current_epoch,
      active_substitute: mesh.getMeshState().active_substitute,
      master_id: mesh.getMeshState().master_id,
      node_count: mesh.listNodes().length,
    },
    corpus: corpus
      ? { windows_total: Object.values(corpus.windows_by_class).reduce((a, w) => a + w.length, 0),
          by_class: Object.fromEntries(Object.entries(corpus.windows_by_class).map(([k, w]) => [k, w.length])) }
      : null,
    tick_ms: DEFAULT_TICK_MS,
    uptime_s: Math.round((Date.now() - (startedAt || Date.now())) / 1000),
  };
}

// ---- schema ----
export function initTwinSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS twin_events (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_twin_events_created ON twin_events (created_at DESC);
    CREATE TABLE IF NOT EXISTS twin_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      scenario TEXT NOT NULL DEFAULT 'mixed',
      tick_ms INTEGER NOT NULL DEFAULT 250,
      updated_at TEXT NOT NULL
    );
  `);
  db.prepare(`INSERT INTO twin_config (id, scenario, tick_ms, updated_at)
    VALUES (1, 'mixed', 250, ?)
    ON CONFLICT(id) DO NOTHING`).run(new Date().toISOString());
}