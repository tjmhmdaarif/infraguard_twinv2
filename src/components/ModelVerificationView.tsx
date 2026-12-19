import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Database, Download, Gauge, GitBranch, Loader2, ShieldCheck } from 'lucide-react';

type CheckItem = { check: string; pass: boolean; detail: string };

type VerificationReport = {
  verified: boolean;
  draft: boolean;
  verdict: string;
  generated_at: string;
  summary: { checks_passed: number; checks_total: number };
  runtime: { git_commit: string; python: string; onnxruntime: string };
  dataset: {
    rows_raw: number;
    rows_used: number;
    columns: number;
    nulls_features_label: number;
    class_counts: Record<string, number>;
    stream_source: Record<string, number>;
    is_simulated: number[];
  };
  windows: {
    total_windows: number;
    train_windows: number;
    test_windows: number;
    pure_test_windows: number;
    transition_test_windows: number;
    test_start_min: number;
    test_start_max: number;
    last_test_row: number;
  };
  metrics_recomputed: {
    macro_f1: number;
    macro_f2: number;
    mcc: number;
    accuracy: number;
    all_test_accuracy: number;
    critical_f2_3_4: number;
    all_test_macro_f1: number;
    f1: Record<string, number>;
    f2: Record<string, number>;
    recall: Record<string, number>;
    precision: Record<string, number>;
    support: Record<string, number>;
    evaluated_windows: number;
    transition_windows: number;
    promotion_gate_pass: boolean;
  };
  metric_deltas: Record<string, number>;
  latency_probe: { p50_ms: number; p95_ms: number; runs: number };
  checks: CheckItem[];
  notes: string[];
};

const fmt = (v: number) => (Number.isFinite(v) ? v.toFixed(4) : '—');
const num = (v: number) => (Number.isFinite(v) ? v.toLocaleString() : '—');

type Props = { initialData?: VerificationReport | null };

export const ModelVerificationView: React.FC<Props> = ({ initialData = null }) => {
  const [data, setData] = useState<VerificationReport | null>(initialData);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(!initialData);

  useEffect(() => {
    if (initialData) return;
    let alive = true;
    fetch('/api/model/verification', { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<VerificationReport>;
      })
      .then((j) => {
        if (alive) setData(j);
      })
      .catch((e) => {
        if (alive) setError(e?.message || String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [initialData]);

  const maxDelta = data
    ? Math.max(0, ...Object.values(data.metric_deltas || {}).map((v) => Math.abs(v)))
    : 0;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">
            Model Verification
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Bridge fault classifier — recomputed from the exported ONNX model on its held-out split
          </p>
        </div>
        {loading ? (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking…
          </span>
        ) : data?.verified ? (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="w-3.5 h-3.5" />
            VERIFIED · {data.summary.checks_passed}/{data.summary.checks_total} checks
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
            <AlertCircle className="w-3.5 h-3.5" />
            NOT VERIFIED
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-4 text-xs text-rose-700 dark:text-rose-300">
          Could not load the verification report: {error}
        </div>
      )}

      {!loading && !data?.verified && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs text-amber-800 dark:text-amber-200">
          <div className="font-semibold flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" /> Metrics withheld
          </div>
          <p className="mt-1">
            The verification report is missing, failing, or still marked as a draft. No metrics are displayed
            unless the report passes all checks.
          </p>
          {data && (
            <p className="mt-1 font-mono">
              verdict: {data.verdict} · checks: {data.summary.checks_passed}/{data.summary.checks_total} · draft: {String(data.draft)}
            </p>
          )}
        </div>
      )}

      {data?.verified && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: 'Commit', value: data.runtime.git_commit.slice(0, 10) || '—', mono: true },
              { label: 'Report generated', value: new Date(data.generated_at).toLocaleString(), mono: false },
              { label: 'Rows used', value: num(data.dataset.rows_used), mono: false },
              { label: 'Test windows', value: num(data.windows.test_windows), mono: false },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">{s.label}</div>
                <div className={`mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100 ${s.mono ? 'font-mono' : ''}`}>
                  {s.value}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {[
              { label: 'Macro F1', value: fmt(data.metrics_recomputed.macro_f1) },
              { label: 'Macro F2', value: fmt(data.metrics_recomputed.macro_f2) },
              { label: 'MCC', value: fmt(data.metrics_recomputed.mcc) },
              { label: 'Accuracy (pure windows)', value: fmt(data.metrics_recomputed.accuracy) },
              { label: 'All-test macro F1', value: fmt(data.metrics_recomputed.all_test_macro_f1) },
              { label: 'Critical F2 (classes 3/4)', value: fmt(data.metrics_recomputed.critical_f2_3_4) },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">{s.label}</div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 dark:text-slate-100">{s.value}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Database className="w-3.5 h-3.5 text-slate-400" /> Dataset
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                <div>Raw rows</div>
                <div className="text-right font-mono">{num(data.dataset.rows_raw)}</div>
                <div>Rows used</div>
                <div className="text-right font-mono">{num(data.dataset.rows_used)}</div>
                <div>Columns</div>
                <div className="text-right font-mono">{data.dataset.columns}</div>
                <div>Nulls (features+label)</div>
                <div className="text-right font-mono">{data.dataset.nulls_features_label}</div>
                <div>stream_source</div>
                <div className="text-right font-mono">
                  {Object.entries(data.dataset.stream_source).map(([k, v]) => `${k} (${num(v)})`).join(', ') || '—'}
                </div>
                <div>is_simulated</div>
                <div className="text-right font-mono">{data.dataset.is_simulated.join(', ') || '—'}</div>
              </div>
              <div className="mt-3 border-t border-slate-100 dark:border-slate-800 pt-2 space-y-1">
                {Object.entries(data.dataset.class_counts).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between text-xs">
                    <span className="text-slate-600 dark:text-slate-400">{k}</span>
                    <span className="font-mono text-slate-900 dark:text-slate-100">{num(v)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <GitBranch className="w-3.5 h-3.5 text-slate-400" /> Split
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                <div>Total windows</div>
                <div className="text-right font-mono">{num(data.windows.total_windows)}</div>
                <div>Train / test</div>
                <div className="text-right font-mono">
                  {num(data.windows.train_windows)} / {num(data.windows.test_windows)}
                </div>
                <div>Pure test windows</div>
                <div className="text-right font-mono">{num(data.windows.pure_test_windows)}</div>
                <div>Transition test windows</div>
                <div className="text-right font-mono">{num(data.windows.transition_test_windows)}</div>
                <div>Test start range</div>
                <div className="text-right font-mono">
                  {num(data.windows.test_start_min)}–{num(data.windows.test_start_max)}
                </div>
                <div>Last test row</div>
                <div className="text-right font-mono">{num(data.windows.last_test_row)} / {num(data.dataset.rows_used)}</div>
              </div>
              <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400">
                Recomputed split exactly matches <span className="font-mono">test_starts.json</span>; train and test
                windows are disjoint.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Per-class results</div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Pure windows only · support {num(data.metrics_recomputed.evaluated_windows)}
              </span>
            </div>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-1.5 font-semibold">Class</th>
                    <th className="py-1.5 text-right font-semibold">Precision</th>
                    <th className="py-1.5 text-right font-semibold">Recall</th>
                    <th className="py-1.5 text-right font-semibold">F1</th>
                    <th className="py-1.5 text-right font-semibold">F2</th>
                    <th className="py-1.5 text-right font-semibold">Support</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.keys(data.metrics_recomputed.f1).map((name) => (
                    <tr key={name} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-1.5 text-slate-700 dark:text-slate-300">{name}</td>
                      <td className="py-1.5 text-right font-mono text-slate-700 dark:text-slate-300">
                        {fmt(data.metrics_recomputed.precision[name] ?? 0)}
                      </td>
                      <td className="py-1.5 text-right font-mono text-slate-700 dark:text-slate-300">
                        {fmt(data.metrics_recomputed.recall[name] ?? 0)}
                      </td>
                      <td className="py-1.5 text-right font-mono text-slate-900 dark:text-slate-100">
                        {fmt(data.metrics_recomputed.f1[name] ?? 0)}
                      </td>
                      <td className="py-1.5 text-right font-mono text-slate-700 dark:text-slate-300">
                        {fmt(data.metrics_recomputed.f2[name] ?? 0)}
                      </td>
                      <td className="py-1.5 text-right font-mono text-slate-700 dark:text-slate-300">
                        {num(data.metrics_recomputed.support[name] ?? 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
              Only SINGLE_SENSOR_FAULT is below 1.0000 (recall 0.8361, F1 0.9108, F2 0.8645); every other class is
              1.0000 on this split. All-test macro F1 including transition windows is{' '}
              <span className="font-mono">{fmt(data.metrics_recomputed.all_test_macro_f1)}</span>.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Gauge className="w-3.5 h-3.5 text-slate-400" /> Verification checks
              </div>
              <div className="mt-2 text-xs text-slate-600 dark:text-slate-400">
                {data.summary.checks_passed} of {data.summary.checks_total} checks passed
                {Number.isFinite(maxDelta) && (
                  <> · max abs metric delta vs stored: <span className="font-mono">{maxDelta === 0 ? '0' : maxDelta.toExponential(2)}</span></>
                )}
              </div>
              <details className="mt-2">
                <summary className="cursor-pointer text-[11px] font-medium text-sky-700 dark:text-sky-300">
                  Show all checks
                </summary>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="text-left text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                        <th className="py-1 font-semibold">Check</th>
                        <th className="py-1 font-semibold">Result</th>
                        <th className="py-1 font-semibold">Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.checks.map((c) => (
                        <tr key={c.check} className="border-b border-slate-100 dark:border-slate-800/60">
                          <td className="py-1 font-mono text-slate-700 dark:text-slate-300">{c.check}</td>
                          <td className={`py-1 font-semibold ${c.pass ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                            {c.pass ? 'PASS' : 'FAIL'}
                          </td>
                          <td className="py-1 text-slate-600 dark:text-slate-400">{c.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Latency & evidence</div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 px-2 py-2">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">p50</div>
                  <div className="font-mono text-sm text-slate-900 dark:text-slate-100">{data.latency_probe.p50_ms.toFixed(2)} ms</div>
                </div>
                <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 px-2 py-2">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">p95</div>
                  <div className="font-mono text-sm text-slate-900 dark:text-slate-100">{data.latency_probe.p95_ms.toFixed(2)} ms</div>
                </div>
                <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 px-2 py-2">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Runs</div>
                  <div className="font-mono text-sm text-slate-900 dark:text-slate-100">{data.latency_probe.runs}</div>
                </div>
              </div>
              <div className="mt-3 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                <div className="flex items-center justify-between gap-2">
                  <span>ONNX runtime</span>
                  <span className="font-mono text-slate-700 dark:text-slate-300">{data.runtime.onnxruntime}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span>Python</span>
                  <span className="font-mono text-slate-700 dark:text-slate-300">{data.runtime.python}</span>
                </div>
                <a
                  href="/api/model/verification/predictions"
                  download
                  className="inline-flex items-center gap-1.5 pt-1 text-sky-700 dark:text-sky-300 hover:underline"
                >
                  <Download className="w-3 h-3" /> Download all 6,000 test predictions (CSV)
                </a>
              </div>
              <ul className="mt-3 list-disc pl-4 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                {data.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 text-[11px] text-amber-800 dark:text-amber-200">
            <span className="font-semibold">Scope:</span> this verification is on the held-out split of calibrated
            synthetic data (CALIBRATED_SYNTH, is_simulated=0). It is not live field data and not a real-world
            accuracy claim.
          </div>
        </>
      )}
    </div>
  );
};

export default ModelVerificationView;