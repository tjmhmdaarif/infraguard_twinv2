import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, Check, Cpu, FlaskConical, Radio, RotateCcw,
  Server, ShieldAlert, ToggleLeft, Wifi,
} from 'lucide-react';

interface TwinStatus {
  enabled: boolean;
  running: boolean;
  scenario: string;
  tick: number;
  failover_active: boolean;
  ml: {
    source: string;
    ready: boolean;
    last: unknown;
    latency_p50_ms: number;
    fallback: boolean;
  };
  mesh: { current_epoch: number; active_substitute: string | null; master_id: string; node_count: number };
  corpus: { windows_total: number; by_class: Record<string, number> } | null;
  tick_ms: number;
  uptime_s: number;
}

interface MeshNode {
  node_id: string;
  zone_id: string;
  role: 'MASTER_GATEWAY' | 'SLAVE_SENSOR' | 'SUBSTITUTE_MASTER';
  sensors: string[];
  cellular_up: boolean;
  battery_pct: number;
  rssi: number;
  last_beacon_at: string | null;
  beacon_age_seconds: number | null;
  epoch_id: number;
}

interface MeshStatus {
  current_epoch: number;
  active_substitute: string | null;
  master_id: string;
  nodes: MeshNode[];
  queue_depth: number;
  inbox_total: number;
}

interface MlPrediction {
  prediction?: string;
  class_id?: number;
  probabilities?: number[];
  node?: string;
  zone?: string;
  latency_ms?: number;
  fallback?: boolean;
  seeded?: boolean;
  tick?: number;
  scenario?: string;
  is_simulated?: boolean;
  ts?: string;
}

interface TwinEvent {
  id: number;
  ts: string;
  kind: 'prediction' | 'failover' | 'restore' | 'cutoff' | 'scenario' | 'system';
  text: string;
  tone: 'slate' | 'amber' | 'sky' | 'rose' | 'emerald';
}

const SCENARIOS = ['mixed', 'normal', 'thermal', 'cable', 'joint', 'sensor-fault', 'master-cutoff'];

const inputClass =
  'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-60';

const CLASSES = ['NORMAL', 'SINGLE_SENSOR_FAULT', 'THERMAL_EXPANSION_DRIFT', 'CABLE_OVERLOAD', 'JOINT_LOCKUP', 'MASTER_NODE_CUTOFF'];

function roleBadge(role: MeshNode['role']) {
  const styles =
    role === 'MASTER_GATEWAY'
      ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
      : role === 'SUBSTITUTE_MASTER'
        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
        : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  return <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${styles}`}>{role.replace(/_/g, ' ')}</span>;
}

function confidence(probabilities?: number[]) {
  if (!Array.isArray(probabilities) || probabilities.length === 0) return null;
  const total = probabilities.reduce((a, b) => a + b, 0) || 1;
  const pct = Math.round((probabilities[0] / total) * 100);
  return pct;
}



export function TwinNetworkPanel({ onNotify, admin = false }: { onNotify: (message: string) => void; admin?: boolean }) {
  const [status, setStatus] = useState<TwinStatus | null>(null);
  const [mesh, setMesh] = useState<MeshStatus | null>(null);
  const [prediction, setPrediction] = useState<MlPrediction | null>(null);
  const [events, setEvents] = useState<TwinEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; description: string; confirmLabel: string; onConfirm: () => void } | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const eventSeq = useRef(0);

  const pushEvent = useCallback((kind: TwinEvent['kind'], text: string, tone: TwinEvent['tone']) => {
    eventSeq.current += 1;
    setEvents((prev) => [{ id: eventSeq.current, ts: new Date().toLocaleTimeString(), kind, text, tone }, ...prev].slice(0, 30));
  }, []);

  const load = useCallback(async (signal: AbortSignal) => {
    // Status is required; mesh is optional (a mesh endpoint failure must not stall the status card).
    try {
      const statusRes = await fetch('/api/twin/status', { signal, cache: 'no-store' });
      if (!statusRes.ok) throw new Error(`twin status ${statusRes.status}`);
      setStatus((await statusRes.json()) as TwinStatus);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') setError(err instanceof Error ? err.message : String(err));
    }
    try {
      const meshRes = await fetch('/api/admin/mesh', { signal, cache: 'no-store' });
      if (meshRes.ok) setMesh((await meshRes.json()) as MeshStatus);
    } catch { /* mesh optional */ }
    setError(null);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const tick = async () => {
      try { await load(controller.signal); } catch (err) { if (active && (err as { name?: string })?.name !== 'AbortError') setError(err instanceof Error ? err.message : String(err)); }
    };
    void tick();
    const interval = setInterval(() => void tick(), 2000);

    // Live stream: ML predictions, switchover/restore, cutoff, telemetry.
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/stream');
      esRef.current = es;
      es.addEventListener('ml_bridge', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as MlPrediction;
          setPrediction(data);
          pushEvent('prediction', `ML → ${data.prediction ?? 'unknown'}${data.seeded ? ' (seeded)' : ''}${data.fallback ? ' (fallback)' : ''}`, data.fallback ? 'amber' : 'sky');
        } catch { /* ignore malformed */ }
      });
      es.addEventListener('mesh.failover', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as { substitute_id?: string; epoch?: number };
          pushEvent('failover', `Failover → ${data.substitute_id ?? 'substitute'} (epoch ${data.epoch ?? '?'})`, 'amber');
        } catch { /* ignore */ }
      });
      es.addEventListener('mesh.restore', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as { master_id?: string; epoch?: number };
          pushEvent('restore', `Restore master → ${data.master_id ?? 'NODE-Z5-BASE'} (epoch ${data.epoch ?? '?'})`, 'sky');
        } catch { /* ignore */ }
      });
      es.addEventListener('twin.cutoff', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as { elected?: boolean };
          pushEvent('cutoff', `Master cutoff ${data.elected ? 'elected a substitute' : 'no candidate online'}`, data.elected ? 'amber' : 'rose');
        } catch { /* ignore */ }
      });
      es.addEventListener('twin.telemetry', () => { /* live row; kept for future charts */ });
    } catch {
      // SSE unavailable — polling still updates status/mesh.
    }

    return () => {
      active = false;
      clearInterval(interval);
      es?.close();
      esRef.current = null;
      controller.abort();
    };
  }, [load, pushEvent]);

  const postControl = useCallback(async (body: Record<string, unknown>, successMsg: string) => {
    setBusy(typeof body.action === 'string' ? body.action : null);
    try {
      const response = await fetch('/api/twin/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        let message = `Request failed (HTTP ${response.status})`;
        try { const b = (await response.json()) as { error?: string }; if (b?.error) message = b.error; } catch { /* ignore */ }
        throw new Error(message);
      }
      await load(new AbortController().signal);
      onNotify(successMsg);
    } catch (err) {
      onNotify(`Twin control failed: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [load, onNotify]);

  const requestCutoff = () => {
    setConfirm({
      title: 'Simulate a master cutoff (twin)?',
      description: 'This runs a mesh election on the simulated 5-node network and promotes a substitute master. It is synthetic and audited.',
      confirmLabel: 'Simulate cutoff',
      onConfirm: () => void postControl({ action: 'simulate-cutoff' }, 'Master cutoff simulated on the twin.'),
    });
  };

  const requestRestore = () => {
    setConfirm({
      title: 'Restore the master node (twin)?',
      description: 'This clears the substitute-master election on the simulated twin and restores NODE-Z5-BASE.',
      confirmLabel: 'Restore master',
      onConfirm: () => void postControl({ action: 'restore-master' }, 'Master restored on the twin.'),
    });
  };

  const toggleEnabled = () => {
    const next = !status?.enabled;
    void postControl({ action: next ? 'enable' : 'disable' }, next ? 'Twin enabled.' : 'Twin disabled.');
  };

  const pct = confidence(prediction?.probabilities);
  const topClass = prediction?.prediction ?? '—';

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-fuchsia-50 text-fuchsia-700 dark:bg-fuchsia-500/10 dark:text-fuchsia-300">
            <Radio className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">Simulated Twin — 5-Node Network + ML</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                <AlertTriangle className="h-2.5 w-2.5" /> SIMULATED
              </span>
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              Synthetic 5-node bridge network (Z1 deck-north, Z2 drainage, Z3 midspan, Z4 pylon-west, Z5 abutment-east master) replayed from a labeled corpus, with per-window ML predictions and live master/substitute failover. Not real hardware.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {status && (
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${status.running ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300' : 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${status.running ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
              {status.running ? 'Running' : 'Stopped'}
            </span>
          )}
          <button
            type="button"
            onClick={() => void load(new AbortController().signal)}
            disabled={busy !== null}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Activity className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </header>

      <div className="space-y-4 p-4">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Live ML prediction + status */}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <Cpu className="h-3.5 w-3.5" /> Live ML prediction
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">{topClass}</div>
            {prediction?.seeded && <div className="text-[10px] text-amber-600 dark:text-amber-400">seeded (scenario)</div>}
            {prediction?.fallback && <div className="text-[10px] text-amber-600 dark:text-amber-400">heuristic fallback (ML unreachable)</div>}
            {!prediction && <div className="text-[11px] text-slate-400">waiting for first window…</div>}
          </div>
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <Activity className="h-3.5 w-3.5" /> Confidence (top class)
            </div>
            <div className="mt-1 flex items-end gap-2">
              <span className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">{pct !== null ? `${pct}%` : '—'}</span>
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div className={`h-full rounded-full ${pct !== null && pct >= 70 ? 'bg-emerald-500' : pct !== null && pct >= 40 ? 'bg-amber-500' : 'bg-rose-500'}`} style={{ width: `${pct ?? 0}%` }} />
              </div>
            </div>
            {Array.isArray(prediction?.probabilities) && (
              <div className="mt-1 flex flex-wrap gap-1">
                {prediction.probabilities.map((p, i) => (
                  <span key={CLASSES[i] ?? i} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[9px] text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                    {CLASSES[i]?.replace(/_/g, ' ').slice(0, 12)} {Math.round((p / ((prediction.probabilities?.reduce((a, b) => a + b, 0) || 1))) * 100)}%
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <Server className="h-3.5 w-3.5" /> ML engine
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
              {status?.ml.ready ? (status.ml.fallback ? 'fallback' : status.ml.source) : 'offline'}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400">p50 {status?.ml.latency_p50_ms ?? 0} ms · 91 inputs</div>
          </div>
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <ShieldAlert className="h-3.5 w-3.5" /> Mesh / failover
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
              {status?.mesh.active_substitute ?? '—'}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400">
              epoch {status?.mesh.current_epoch ?? 0} · master {status?.mesh.master_id ?? '—'} · {status?.mesh.node_count ?? 0} nodes
              {status?.failover_active && <span className="ml-1 text-amber-600 dark:text-amber-400">· FAILOVER ACTIVE</span>}
            </div>
          </div>
        </div>

        {/* 5-node topology */}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-400">
            <Wifi className="h-3.5 w-3.5" /> Node topology (roles from the live mesh)
          </div>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
            {(mesh?.nodes ?? []).map((node) => {
              const isSub = node.node_id === status?.mesh.active_substitute;
              const isMaster = node.node_id === status?.mesh.master_id;
              const border = isSub ? 'border-amber-400 dark:border-amber-600' : isMaster ? 'border-sky-400 dark:border-sky-600' : 'border-slate-200 dark:border-slate-800';
              return (
                <div key={node.node_id} className={`rounded-lg border p-2 ${border} bg-white dark:bg-slate-900`}>
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200">{node.node_id.replace('NODE-', '')}</span>
                    {roleBadge(node.role)}
                  </div>
                  <div className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">{node.zone_id}</div>
                  <div className="mt-1 flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                    <Wifi className={`h-2.5 w-2.5 ${node.cellular_up ? 'text-emerald-500' : 'text-rose-500'}`} />
                    {node.cellular_up ? 'Up' : 'Down'} · {Math.round(node.battery_pct)}% · {Math.round(node.rssi)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400 dark:text-slate-500">
                    {node.sensors.length} sensor{node.sensors.length === 1 ? '' : 's'} · {node.beacon_age_seconds === null ? 'no beacon' : `${node.beacon_age_seconds}s`}
                  </div>
                </div>
              );
            })}
            {(!mesh || mesh.nodes.length === 0) && (
              <div className="col-span-full rounded-lg border border-dashed border-slate-300 p-3 text-center text-[11px] text-slate-400 dark:border-slate-700">
                No nodes reported — start the twin to beacon the 5-node mesh.
              </div>
            )}
          </div>
        </div>

        {/* Twin controls (admin-only) */}
        {admin && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-[180px] flex-1">
            <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">Scenario</span>
            <select
              value={status?.scenario ?? 'mixed'}
              disabled={busy !== null}
              onChange={(e) => void postControl({ action: 'set-scenario', scenario: e.target.value }, `Scenario set to ${e.target.value}.`)}
              className={inputClass}
            >
              {SCENARIOS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <button
            type="button"
            onClick={requestCutoff}
            disabled={busy !== null}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-300 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-amber-900 dark:text-amber-300 dark:hover:bg-amber-950/40"
          >
            {busy === 'simulate-cutoff' ? <Activity className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5" />}
            Simulate cutoff
          </button>
          <button
            type="button"
            onClick={requestRestore}
            disabled={busy !== null}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {busy === 'restore-master' ? <Activity className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
            Restore master
          </button>
          <button
            type="button"
            onClick={toggleEnabled}
            disabled={busy !== null}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 ${status?.enabled ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
          >
            {busy === (status?.enabled ? 'disable' : 'enable') ? <Activity className="h-3.5 w-3.5 animate-spin" /> : status?.enabled ? <ToggleLeft className="h-3.5 w-3.5" /> : <ToggleLeft className="h-3.5 w-3.5" />}
            {status?.enabled ? 'Disable twin' : 'Enable twin'}
          </button>
        </div>
        )}

        {/* Event log */}
        <div>
          <div className="mb-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-400">Event log (live from /api/stream)</div>
          {events.length === 0 ? (
            <p className="text-[11px] text-slate-400">No events yet — predictions and switchovers will appear here.</p>
          ) : (
            <ul className="space-y-1">
              {events.map((ev) => {
                const dot = ev.tone === 'amber' ? 'bg-amber-500' : ev.tone === 'sky' ? 'bg-sky-500' : ev.tone === 'rose' ? 'bg-rose-500' : ev.tone === 'emerald' ? 'bg-emerald-500' : 'bg-slate-400';
                return (
                  <li key={ev.id} className="flex items-start gap-2 text-[11px]">
                    <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
                    <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500">{ev.ts}</span>
                    <span className="text-slate-700 dark:text-slate-300">{ev.text}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <p className="flex items-start gap-1.5 border-t border-slate-100 pt-2 text-[10px] leading-relaxed text-slate-400 dark:border-slate-800 dark:text-slate-500">
          <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
          Simulated data only. Replay corpus: {status?.corpus ? `${status.corpus.windows_total} windows` : '—'} ·
          predictions from the validated window model (91 inputs: 68 static + 18 nonlinear + 5 ST-GAE). Controls are admin-only and audited.
        </p>
      </div>

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={() => setConfirm(null)}>
          <div role="dialog" aria-modal="true" aria-label={confirm.title} className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-slate-800 dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{confirm.title}</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">{confirm.description}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirm(null)} className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Cancel</button>
              <button type="button" onClick={() => { const c = confirm; setConfirm(null); c.onConfirm(); }} className="cursor-pointer rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700">{confirm.confirmLabel}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}