// Functional test for the simulated 5-node twin: corpus replay + validated ML predictions
// via the window service, mesh failover/restore, and /api/stream SSE events.
// Run: TWIN_ML_URL=http://127.0.0.1:8103 node --import tsx --test --test-force-exit tests/twin.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ensurePlatformSchema, setFlag } from '../server/platform/store.ts';
import { initMeshSchema, setMeshStateAsync } from '../server/platform/mesh.ts';
import { db } from '../server/db.ts';
import { initSsePubSub, registerSseClient } from '../server/pipeline.ts';
import { initPubSub } from '../server/platform/pubsub.ts';
import {
  initTwinSchema, startTwin, stopTwin, handleTwinControl, getTwinStatus,
} from '../server/twin/syntheticTwin.ts';

type Ev = [string, unknown];
const events: Ev[] = [];
let unsubscribe: (() => void) | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CLASSES = ['NORMAL','SINGLE_SENSOR_FAULT','THERMAL_EXPANSION_DRIFT','CABLE_OVERLOAD','JOINT_LOCKUP','MASTER_NODE_CUTOFF'];
const eventsOf = (kind: string) => events.filter(([e]) => e === kind);

function waitFor(pred: () => boolean, timeoutMs = 12000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (pred()) { clearInterval(iv); resolve(); }
      else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); reject(new Error('waitFor timeout')); }
    }, 100);
  });
}

// Clean mesh epoch/topology in BOTH SQLite and Redis (the shared test DB/Redis may hold stale state).
async function resetMesh(): Promise<void> {
  await setMeshStateAsync({ current_epoch: 1, active_substitute: null, master_id: 'NODE-Z5-BASE', received: 0, duplicates: 0, rejected: 0, flushed: 0 });
  db.exec('DELETE FROM mesh_epochs');
  db.prepare(`UPDATE mesh_nodes SET role='SLAVE_SENSOR', last_beacon_at=? WHERE node_id != 'NODE-Z5-BASE'`).run(new Date().toISOString());
  db.prepare(`UPDATE mesh_nodes SET role='MASTER_GATEWAY', last_beacon_at=? WHERE node_id='NODE-Z5-BASE'`).run(new Date().toISOString());
  // fresh candidate beacons so the election has online gateway_capable nodes
  const { recordBeacon } = await import('../server/platform/mesh.ts');
  recordBeacon('NODE-Z1-NORTH', { cellular_up: 1, battery_pct: 96, rssi: -54 });
  recordBeacon('NODE-Z4-PYLON', { cellular_up: 1, battery_pct: 96, rssi: -56 });
}

before(async () => {
  process.env.TWIN_ML_URL = process.env.TWIN_ML_URL || 'http://127.0.0.1:8103';
  ensurePlatformSchema();
  setFlag('twin_simulated_network', true);
  initMeshSchema();
  initTwinSchema();
  await resetMesh();
  initSsePubSub();
  await initPubSub();
  unsubscribe = registerSseClient((event, data) => { events.push([event, data]); });
  const r = await startTwin();
  assert.equal(r.ok, true, r.error || 'startTwin failed');
});

after(() => { stopTwin(); unsubscribe?.(); });

test('twin starts and streams telemetry + ml_bridge with a valid 6-class prediction', async () => {
  await waitFor(() => eventsOf('twin.telemetry').length > 5 && eventsOf('ml_bridge').length > 0, 15000);
  const st = getTwinStatus();
  assert.equal(st.running, true);
  assert.equal(st.enabled, true);
  assert.ok(st.ml.ready, 'ml service should be ready');
  const ml = eventsOf('ml_bridge').at(-1)![1] as any;
  assert.ok(CLASSES.includes(ml.prediction), `bad prediction: ${ml.prediction}`);
  assert.equal(ml.probabilities.length, 6);
  assert.ok(Math.abs((ml.probabilities as number[]).reduce((a: number, b: number) => a + b, 0) - 1) < 1e-6);
  const tel = eventsOf('twin.telemetry').at(-1)![1] as any;
  assert.ok(Array.isArray(tel.row) && tel.row.length === 12, 'telemetry row should be 12 channels');
  assert.equal(tel.is_simulated, true);
});

test('set-scenario cable-overload drives ML to CABLE_OVERLOAD (seeded + streaming)', async () => {
  const r = await handleTwinControl({ action: 'set-scenario', scenario: 'cable-overload' });
  assert.equal(r.ok, true);
  await waitFor(() => eventsOf('ml_bridge').some(([, d]) => (d as any).prediction === 'CABLE_OVERLOAD'), 10000);
  assert.equal((eventsOf('ml_bridge').at(-1)![1] as any).prediction, 'CABLE_OVERLOAD');
});

test('set-scenario joint-lockup drives ML to JOINT_LOCKUP', async () => {
  await handleTwinControl({ action: 'set-scenario', scenario: 'joint-lockup' });
  await waitFor(() => eventsOf('ml_bridge').some(([, d]) => (d as any).prediction === 'JOINT_LOCKUP'), 10000);
  assert.equal((eventsOf('ml_bridge').at(-1)![1] as any).prediction, 'JOINT_LOCKUP');
});

test('simulate-cutoff elects a substitute master; restore-master clears it', async () => {
  await resetMesh(); // clean epoch/topology + fresh candidate beacons
  await sleep(800);
  const c = await handleTwinControl({ action: 'simulate-cutoff' }) as { ok: boolean; result?: { elected: boolean; node_id?: string } };
  assert.equal(c.ok, true);
  assert.equal(c.result?.elected, true, 'expected a substitute master to be elected');
  assert.ok(c.result?.node_id && c.result.node_id !== 'NODE-Z5-BASE');
  await waitFor(() => eventsOf('mesh.failover').length > 0, 8000);
  const fo = eventsOf('mesh.failover').at(-1)![1] as any;
  assert.ok(fo.substitute_id && fo.substitute_id !== 'NODE-Z5-BASE', 'failover should name a substitute');
  assert.ok(typeof fo.epoch === 'number', 'failover should report an epoch');
  assert.ok(getTwinStatus().mesh.active_substitute, 'active_substitute should be set');
  const rr = await handleTwinControl({ action: 'restore-master' }) as { ok: boolean };
  assert.equal(rr.ok, true);
  await waitFor(() => eventsOf('mesh.restore').length > 0, 8000);
  assert.equal(getTwinStatus().mesh.active_substitute, null);
  assert.equal(getTwinStatus().mesh.master_id, 'NODE-Z5-BASE');
});

test('disable stops the twin (no new ml_bridge); enable resumes', async () => {
  const before = events.filter(([e]) => e === 'ml_bridge').length;
  const d = await handleTwinControl({ action: 'disable' });
  assert.equal(d.enabled, false);
  await waitFor(() => getTwinStatus().running === false, 5000);
  await sleep(800); // quiet period past the tick interval — no new ml_bridge after this
  const after = events.filter(([e]) => e === 'ml_bridge').length;
  assert.ok(after <= before + 1, 'twin stopped should stop emitting ml_bridge');
  const e = await handleTwinControl({ action: 'enable' });
  assert.equal(e.ok, true);
  await waitFor(() => getTwinStatus().running === true, 5000);
});