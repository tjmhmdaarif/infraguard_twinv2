import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Brain,
  CheckCircle2,
  Database,
  Download,
  FileJson,
  Loader2,
  Play,
  Upload,
} from 'lucide-react';
import ModelVerificationView from './ModelVerificationView';

const CLASS_NAMES = [
  'NORMAL',
  'SINGLE_SENSOR_FAULT',
  'THERMAL_EXPANSION_DRIFT',
  'CABLE_OVERLOAD',
  'JOINT_LOCKUP',
  'MASTER_NODE_CUTOFF',
];

const FEATURE_LABELS = [
  'temp_c',
  'humidity_rh',
  'rain_moisture',
  'accel_x',
  'accel_y',
  'accel_z',
  'cable_tension_kn',
  'expansion_mm',
  'pier_tilt_arcsec',
  'traffic_load',
  'rain_rate_mm_hr',
  'gateway_heartbeat',
];

type MLStatus = {
  ok: boolean;
  generated_at: string;
  model: any | null;
  dataset: any | null;
  verification: {
    verified: boolean;
    draft: boolean;
    verdict: string;
    summary: { checks_passed: number; checks_total: number };
  } | null;
  service: { ready: boolean; port: string; backend: string; script: string };
  models: Array<Record<string, any>>;
};

type Prediction = {
  ok: boolean;
  backend: string;
  prediction?: string;
  class_id?: number;
  probabilities?: number[];
  confidence?: number;
  rows?: number;
  error?: string;
  hint?: string;
};

const fmt = (value: unknown, digits = 4) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
};

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString() : '—';
};

const parseCsvWindow = (text: string): number[][] | null => {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const rows: number[][] = [];
  for (const line of lines) {
    const cells = line.split(/[,;\t]/).map((cell) => Number(cell.trim()));
    if (cells.length !== 12 || !cells.every((value) => Number.isFinite(value))) continue;
    rows.push(cells);
    if (rows.length === 60) break;
  }
  return rows.length === 60 ? rows : null;
};

export const MlModelsView: React.FC = () => {
  const [status, setStatus] = useState<MLStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [sampleKind, setSampleKind] = useState<'normal' | 'fault'>('normal');
  const [windowData, setWindowData] = useState<number[][] | null>(null);
  const [prediction, setPrediction] = useState<Prediction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/ml/status', { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<MLStatus>;
      })
      .then((data) => {
        if (alive) setStatus(data);
      })
      .catch((err) => {
        if (alive) setStatusError((err as Error)?.message || String(err));
      })
      .finally(() => {
        if (alive) setLoadingStatus(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setPrediction(null);
    setError(null);
    fetch(`/ml/sample_${sampleKind}.json`, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`sample HTTP ${response.status}`);
        return response.json() as Promise<{ window: number[][] }>;
      })
      .then((payload) => {
        if (alive) setWindowData(payload.window);
      })
      .catch((err) => {
        if (alive) setError((err as Error)?.message || String(err));
      });
    return () => {
      alive = false;
    };
  }, [sampleKind]);

  const loadSample = async (kind: 'normal' | 'fault') => {
    setSampleKind(kind);
  };

  const runInference = async () => {
    if (!windowData) {
      setError('No window loaded. Choose a sample or upload a CSV.');
      return;
    }
    setBusy(true);
    setError(null);
    setPrediction(null);
    try {
      const response = await fetch('/api/ml/predict', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ window: windowData }),
      });
      const payload = (await response.json()) as Prediction;
      setPrediction(payload);
      if (!payload.ok) setError(payload.error || 'Inference failed');
    } catch (err) {
      setError((err as Error)?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCsv = async (file: File) => {
    setBusy(true);
    setError(null);
    setPrediction(null);
    try {
      const text = await file.text();
      const parsed = parseCsvWindow(text);
      if (!parsed) {
        setError('CSV must contain 60 data rows with 12 numeric columns each (a header row is allowed).');
        return;
      }
      setWindowData(parsed);
    } catch (err) {
      setError((err as Error)?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const clf = status?.model?.classifier;
  const verification = status?.verification;
  const dataset = status?.dataset;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">
            ML Models & Dataset
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Trained LightGBM/ONNX fault classifier · 500k-row calibrated dataset · 60-sample inference
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loadingStatus ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading model registry…
            </span>
          ) : status?.service.ready ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" /> ONNX inference online
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
              <AlertCircle className="w-3.5 h-3.5" /> Inference service unavailable
            </span>
          )}
        </div>
      </div>

      {statusError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-4 text-xs text-rose-700 dark:text-rose-300">
          Could not load the model registry: {statusError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {(status?.models || []).map((model) => (
          <div key={String(model.name)} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center gap-2">
              <Brain className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{String(model.name)}</div>
            </div>
            <div className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">{String(model.file)}</div>
            <div className="mt-2 text-xs text-slate-600 dark:text-slate-400">{String(model.backend)}</div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 px-2 py-1.5">
                <div className="text-slate-500 dark:text-slate-400">Inputs</div>
                <div className="font-mono text-slate-900 dark:text-slate-100">{String(model.inputs)}</div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 px-2 py-1.5">
                <div className="text-slate-500 dark:text-slate-400">Outputs</div>
                <div className="font-mono text-slate-900 dark:text-slate-100">{String(model.outputs)}</div>
              </div>
            </div>
            {model.metrics?.macro_f1 !== undefined && (
              <div className="mt-3 border-t border-slate-100 dark:border-slate-800 pt-2 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <div className="flex justify-between"><span>Macro F1</span><span className="font-mono text-slate-900 dark:text-slate-100">{fmt(model.metrics.macro_f1)}</span></div>
                <div className="flex justify-between"><span>MCC</span><span className="font-mono text-slate-900 dark:text-slate-100">{fmt(model.metrics.mcc)}</span></div>
                <div className="flex justify-between"><span>Gate</span><span className={`font-mono ${model.metrics.promotion_gate_pass ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{model.metrics.promotion_gate_pass ? 'PASS' : 'FAIL'}</span></div>
              </div>
            )}
            {model.metrics?.onnx_latency && (
              <div className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                p50 {fmt(model.metrics.onnx_latency.p50_ms, 2)} ms · p95 {fmt(model.metrics.onnx_latency.p95_ms, 2)} ms
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-slate-400" />
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Dataset</div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
            <div>Rows</div><div className="text-right font-mono">{num(dataset?.rows)}</div>
            <div>Windows</div><div className="text-right font-mono">{num(dataset?.windows)}</div>
            <div>Train / test</div><div className="text-right font-mono">{num(dataset?.train_windows)} / {num(dataset?.test_windows)}</div>
            <div>Source</div><div className="text-right font-mono">{String(dataset?.source_mode || '—')}</div>
            <div>is_simulated</div><div className="text-right font-mono">{String(dataset?.is_simulated ?? '—')}</div>
            <div>Size</div><div className="text-right font-mono">{dataset?.size_bytes ? `${(dataset.size_bytes / 1024 / 1024).toFixed(1)} MB` : '—'}</div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <a
              href="/api/ml/dataset/download"
              download
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 px-3 py-1.5 text-[11px] font-semibold text-white"
            >
              <Download className="w-3.5 h-3.5" /> Download parquet
            </a>
            {dataset?.sha256 && (
              <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400" title={dataset.sha256}>
                sha256 {dataset.sha256.slice(0, 16)}…
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-400" />
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Live inference</div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadSample('normal')}
              className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold cursor-pointer ${sampleKind === 'normal' ? 'border-sky-600 bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300' : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
            >
              Normal sample
            </button>
            <button
              type="button"
              onClick={() => loadSample('fault')}
              className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold cursor-pointer ${sampleKind === 'fault' ? 'border-rose-600 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300' : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
            >
              Fault sample
            </button>
            <button
              type="button"
              onClick={runInference}
              disabled={busy || !windowData}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Run ONNX inference
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300"
            >
              <Upload className="w-3.5 h-3.5" /> CSV
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void handleCsv(file);
                event.target.value = '';
              }}
            />
          </div>
          <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
            Window: 60 rows × 12 features ({FEATURE_LABELS.join(', ')}). CSV may include a header row.
          </p>
          {error && (
            <div className="mt-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-2 text-[11px] text-rose-700 dark:text-rose-300">
              {error}
              {prediction?.hint && <div className="mt-1 text-rose-600 dark:text-rose-400">{prediction.hint}</div>}
            </div>
          )}
          {prediction?.ok && (
            <div className="mt-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-emerald-800 dark:text-emerald-200">{prediction.prediction}</div>
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">
                  confidence {fmt(prediction.confidence, 2)} · class {prediction.class_id} · {prediction.rows} rows
                </div>
              </div>
              <div className="mt-2 space-y-1">
                {(prediction.probabilities || []).map((probability, index) => (
                  <div key={CLASS_NAMES[index]} className="flex items-center gap-2 text-[11px]">
                    <span className="w-44 shrink-0 text-slate-600 dark:text-slate-400">{CLASS_NAMES[index]}</span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full ${index === prediction.class_id ? 'bg-emerald-600' : 'bg-slate-400 dark:bg-slate-600'}`}
                        style={{ width: `${Math.max(0, Math.min(100, probability * 100))}%` }}
                      />
                    </div>
                    <span className="w-12 text-right font-mono text-slate-700 dark:text-slate-300">{fmt(probability, 3)}</span>
                  </div>
                ))}
              </div>
              <div className="mt-2 text-[10px] text-slate-500 dark:text-slate-400">backend: {prediction.backend}</div>
            </div>
          )}
        </div>
      </div>

      {verification && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Verification summary</div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {verification.verified ? 'PASS' : 'NOT VERIFIED'} · {verification.summary.checks_passed}/{verification.summary.checks_total} checks · {verification.verdict}
              </div>
            </div>
            <CheckCircle2 className={`w-5 h-5 ${verification.verified ? 'text-emerald-500' : 'text-rose-500'}`} />
          </div>
        </div>
      )}

      <ModelVerificationView />
    </div>
  );
};

export default MlModelsView;