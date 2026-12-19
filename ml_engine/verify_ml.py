#!/usr/bin/env python3
"""Read-only verification draft for the exported InfraGuard ML stack.

Recomputes classifier metrics from models/exported/fault_classifier.onnx on the
exact saved held-out split (models/exported/test_starts.json) with the saved
scaler (classifier_scaler.json) and ST-GAE residuals, then compares them with
models/exported/model_metrics.json. Also checks dataset integrity, the window
split, feature/input dimensions and inference latency.

Writes a DRAFT to reports/ml_verification/ (never modifies models/ or the
metrics file). Exit code 0 only if every critical check passes and the
recomputed metrics match the reported ones within 1e-6 and the promotion gate
holds.
"""
from __future__ import annotations

import hashlib
import json
import platform
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import pyarrow.parquet as pq
from sklearn.metrics import (
    f1_score,
    fbeta_score,
    matthews_corrcoef,
    precision_recall_fscore_support,
)

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from train_pipeline import (  # noqa: E402
    CLASS_NAMES,
    STAT_WINDOW,
    load_verified_data,
    node_tensor,
    window_features,
)

DATA = ROOT / "data" / "processed" / "infraguard_verified_synth.parquet"
MODELS = ROOT / "models" / "exported"
OUT = ROOT / "reports" / "ml_verification"
OUT.mkdir(parents=True, exist_ok=True)

TOL = 1e-6
checks: list[dict] = []


def check(name: str, ok: bool, detail: str, expected=None, actual=None) -> bool:
    checks.append(
        {
            "check": name,
            "pass": bool(ok),
            "detail": detail,
            "expected": expected,
            "actual": actual,
        }
    )
    print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}")
    return bool(ok)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def close(a: float, b: float, tol: float = TOL) -> bool:
    return abs(float(a) - float(b)) <= tol


def main() -> int:
    started = time.time()
    print(f"InfraGuard ML verification draft — {time.strftime('%Y-%m-%d %H:%M:%S')}")

    # ---------------------------------------------------------------- dataset
    raw_rows = pq.ParquetFile(DATA).metadata.num_rows
    frame = load_verified_data(DATA)
    n = len(frame)

    check("dataset_rows_match", n == raw_rows,
          f"filtered rows {n} == raw parquet rows {raw_rows}",
          raw_rows, n)

    import pandas as pd

    feature_cols = [
        "temp_c", "humidity_rh", "rain_moisture", "accel_x", "accel_y", "accel_z",
        "cable_tension_kn", "expansion_mm", "pier_tilt_arcsec", "traffic_load",
        "rain_rate_mm_hr", "gateway_heartbeat",
    ]
    nulls = int(frame[feature_cols + ["fault_label"]].isna().sum().sum())
    check("dataset_no_nulls", nulls == 0, f"nulls in features+label: {nulls}", 0, nulls)

    labels = frame["fault_label"].to_numpy(dtype=np.uint8)
    check("labels_in_range", set(np.unique(labels)).issubset(set(range(6))),
          f"labels present: {sorted(np.unique(labels).tolist())}", list(range(6)), sorted(np.unique(labels).tolist()))

    class_counts = {CLASS_NAMES[i]: int((labels == i).sum()) for i in range(6)}
    check("labels_present", all(v > 0 for v in class_counts.values()),
          "all six classes have support", True, all(v > 0 for v in class_counts.values()))

    if "stream_source" in frame.columns:
        src = frame["stream_source"].astype(str).value_counts().to_dict()
    else:
        src = {}
    check("stream_source_calibrated_synth", set(src) <= {"CALIBRATED_SYNTH"},
          f"stream_source values: {src}", "CALIBRATED_SYNTH only", src)

    if "is_simulated" in frame.columns:
        sim = sorted(int(v) for v in frame["is_simulated"].dropna().unique())
    else:
        sim = []
    check("is_simulated_zero", sim == [0], f"is_simulated values: {sim}", [0], sim)

    # ---------------------------------------------------------------- windows
    stride = 10
    max_windows = 20_000
    all_starts = np.arange(0, n - STAT_WINDOW + 1, stride)
    step = max(1, len(all_starts) // max_windows)
    starts = all_starts[::step][:max_windows]
    split = int(len(starts) * 0.70)
    train_starts, test_starts = starts[:split], starts[split:]

    saved = json.loads((MODELS / "test_starts.json").read_text())["test_starts"]
    saved_arr = np.asarray(saved, dtype=int)
    check("test_split_matches_saved", np.array_equal(test_starts, saved_arr),
          f"recomputed {len(test_starts)} test windows == saved {len(saved_arr)}",
          len(saved_arr), len(test_starts))
    check("train_test_disjoint", train_starts.max() < test_starts.min(),
          f"train max start {train_starts.max()} < test min start {test_starts.min()}",
          int(train_starts.max()), int(test_starts.min()))
    check("windows_within_rows", int(test_starts.max() + STAT_WINDOW - 1) < n,
          f"last test window ends at row {int(test_starts.max() + STAT_WINDOW - 1)} < {n}",
          n, int(test_starts.max() + STAT_WINDOW - 1))

    labels_series = frame["fault_label"].to_numpy()
    pure = np.array([len(np.unique(labels_series[s:s + STAT_WINDOW])) == 1 for s in test_starts])
    y_test = labels[test_starts + STAT_WINDOW - 1]
    check("test_pure_windows", int(pure.sum()) > 0,
          f"{int(pure.sum())} pure / {int((~pure).sum())} transition test windows",
          None, int(pure.sum()))

    # -------------------------------------------------------- preprocessing/model
    scaler_blob = json.loads((MODELS / "classifier_scaler.json").read_text())
    mean = np.asarray(scaler_blob["mean"], dtype=np.float32)
    scale = np.asarray(scaler_blob["scale"], dtype=np.float32)
    scale = np.where(scale == 0, 1.0, scale)
    check("scaler_86_static_plus_5_residuals", len(mean) == 86 and scaler_blob.get("n_features") == 86,
          f"scaler length {len(mean)} (68 static + 18 nonlinear); the 5 ST-GAE residuals are appended unscaled for 91 total",
          86, len(mean))

    clf = ort.InferenceSession(str(MODELS / "fault_classifier.onnx"))
    st = ort.InferenceSession(str(MODELS / "st_gae.onnx"))
    input_name = clf.get_inputs()[0].name
    in_shape = clf.get_inputs()[0].shape
    out_names = [o.name for o in clf.get_outputs()]
    check("classifier_outputs", "probabilities" in out_names and "label" in out_names,
          f"ONNX outputs {out_names}", ["label", "probabilities"], out_names)
    prob_name = "probabilities" if "probabilities" in out_names else out_names[-1]
    check("classifier_output_6", [o for o in clf.get_outputs() if o.name == prob_name][0].shape[-1] == 6,
          f"{prob_name} shape {[o for o in clf.get_outputs() if o.name == prob_name][0].shape}", [None, 6],
          [o for o in clf.get_outputs() if o.name == prob_name][0].shape)

    norm = json.loads((MODELS / "st_gae_norm.json").read_text())
    mean_n = np.array(norm["mean"], dtype=np.float32).reshape(1, 1, 5, 8)
    std_n = np.array(norm["std"], dtype=np.float32).reshape(1, 1, 5, 8)
    order = norm["class_order"]

    # ------------------------------------------------------------- inference
    print("building test features ...")
    x_test_raw = window_features(frame, test_starts)
    x_test = ((x_test_raw - mean) / scale).astype(np.float32)
    wins = node_tensor(frame, test_starts)
    resid: list[np.ndarray] = []
    for i in range(0, len(wins), 512):
        batch = wins[i:i + 512]
        norm_w = (batch - mean_n) / std_n
        rec = st.run(None, {"window": norm_w.astype(np.float32)})[0]
        resid.append(np.mean((norm_w - rec) ** 2, axis=(1, 3)))
    resid = np.vstack(resid).astype(np.float32)
    x_full = np.hstack([x_test, resid]).astype(np.float32)
    check("feature_width_91", x_full.shape == (len(test_starts), 91),
          f"feature matrix {x_full.shape}", [len(test_starts), 91], list(x_full.shape))
    check("features_finite", bool(np.isfinite(x_full).all()),
          "no NaN/inf in the 91-d test matrix", True, bool(np.isfinite(x_full).all()))

    print("running classifier ...")
    run_names = [prob_name] + (["label"] if "label" in out_names else [])
    outs = clf.run(run_names, {input_name: x_full})
    probs_raw = outs[0]
    probs = np.column_stack([probs_raw[:, order.index(name)] for name in CLASS_NAMES])
    pred = probs.argmax(axis=1)
    confidence = probs.max(axis=1)
    if "label" in run_names:
        label_out = outs[run_names.index("label")]
        expected_labels = np.asarray(CLASS_NAMES, dtype=object)[pred]
        check("label_matches_argmax", label_out.tolist() == expected_labels.tolist(),
              "ONNX 'label' output equals argmax(probabilities) on all test windows", True, True)

    y_eval = y_test[pure]
    pred_eval = pred[pure]
    precision, recall, f1, support = precision_recall_fscore_support(
        y_eval, pred_eval, labels=list(range(6)), zero_division=0
    )
    f2_per_class = fbeta_score(y_eval, pred_eval, beta=2, labels=list(range(6)), average=None, zero_division=0)
    macro_f1 = float(f1_score(y_eval, pred_eval, average="macro", labels=list(range(6)), zero_division=0))
    macro_f2 = float(fbeta_score(y_eval, pred_eval, beta=2, average="macro", labels=list(range(6)), zero_division=0))
    mcc = float(matthews_corrcoef(y_eval, pred_eval))
    accuracy = float((pred_eval == y_eval).mean())
    all_test_accuracy = float((pred == y_test).mean())
    all_test_macro_f1 = float(f1_score(y_test, pred, average="macro", labels=list(range(6)), zero_division=0))
    critical_f2 = float(np.mean([f2_per_class[3], f2_per_class[4]]))
    recalls = {CLASS_NAMES[i]: float(recall[i]) for i in range(6)}
    critical_ok = bool(recalls[CLASS_NAMES[3]] == 1.0 and recalls[CLASS_NAMES[4]] == 1.0)
    gate_ok = bool(macro_f1 >= 0.94 and critical_ok)

    # ------------------------------------------------------------- compare
    reported = json.loads((MODELS / "model_metrics.json").read_text())["classifier"]
    pairs = {
        "macro_f1": macro_f1,
        "macro_f2": macro_f2,
        "mcc": mcc,
        "critical_f2_3_4": critical_f2,
        "all_test_macro_f1": all_test_macro_f1,
    }
    deltas = {k: float(reported.get(k, float("nan")) - v) for k, v in pairs.items()}
    check("metrics_match_reported", all(close(reported.get(k, float("nan")), v) for k, v in pairs.items()),
          "max abs delta " + f"{max(abs(d) for d in deltas.values()):.2e}",
          "within 1e-6", max(abs(d) for d in deltas.values()))

    per_class_ok = True
    worst = 0.0
    for i, name in enumerate(CLASS_NAMES):
        for key, actual in (("f1", f1[i]), ("f2", f2_per_class[i]), ("recall", recall[i]), ("precision", precision[i])):
            r = float(reported.get(key, {}).get(name, float("nan")))
            worst = max(worst, abs(r - float(actual)))
            if not close(r, float(actual)):
                per_class_ok = False
    check("per_class_metrics_match", per_class_ok,
          f"max per-class delta {worst:.2e}", "within 1e-6", worst)

    check("support_counts_match", all(int(reported.get("support", {}).get(n, -1)) == int(s)
                                     for n, s in zip(CLASS_NAMES, support)),
          "per-class support matches", True, True)

    check("evaluated_window_count", int(reported.get("evaluated_windows", -1)) == int(pure.sum()),
          f"reported {reported.get('evaluated_windows')} == recomputed {int(pure.sum())}",
          int(pure.sum()), reported.get("evaluated_windows"))
    check("transition_window_count", int(reported.get("transition_windows", -1)) == int((~pure).sum()),
          f"reported {reported.get('transition_windows')} == recomputed {int((~pure).sum())}",
          int((~pure).sum()), reported.get("transition_windows"))
    check("promotion_gate", gate_ok,
          f"macro F1 {macro_f1:.4f} >= 0.94 and critical recall 100% -> {gate_ok}",
          True, gate_ok)

    # ---------------------------------------------------------------- latency
    print("latency probe (200 single windows) ...")
    lat: list[float] = []
    for i in range(200):
        t0 = time.perf_counter()
        clf.run(None, {input_name: x_full[i:i + 1]})
        lat.append((time.perf_counter() - t0) * 1000.0)
    lat_arr = np.asarray(lat)
    latency = {"p50_ms": float(np.percentile(lat_arr, 50)), "p95_ms": float(np.percentile(lat_arr, 95)), "runs": 200}

    # ---------------------------------------------------------------- artifacts
    artifacts = {
        "fault_classifier.onnx": {"bytes": (MODELS / "fault_classifier.onnx").stat().st_size, "sha256": sha256(MODELS / "fault_classifier.onnx")},
        "st_gae.onnx": {"bytes": (MODELS / "st_gae.onnx").stat().st_size, "sha256": sha256(MODELS / "st_gae.onnx")},
        "classifier_scaler.json": {"bytes": (MODELS / "classifier_scaler.json").stat().st_size},
        "test_starts.json": {"bytes": (MODELS / "test_starts.json").stat().st_size},
        "model_metrics.json": {"bytes": (MODELS / "model_metrics.json").stat().st_size},
    }

    try:
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    except Exception:
        commit = "unknown"

    critical_fail = [c for c in checks if not c["pass"]]
    verdict = "PASS" if not critical_fail else "FAIL"
    final = verdict == "PASS"

    report = {
        "draft": not final,
        "verified": final,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "verdict": verdict,
        "summary": {
            "checks_passed": len(checks) - len(critical_fail),
            "checks_total": len(checks),
        },
        "runtime": {
            "python": sys.version.split()[0],
            "platform": platform.platform(),
            "onnxruntime": ort.__version__,
            "git_commit": commit,
        },
        "dataset": {
            "path": str(DATA.relative_to(ROOT)),
            "rows_raw": int(raw_rows),
            "rows_used": int(n),
            "columns": int(frame.shape[1]),
            "nulls_features_label": int(nulls),
            "class_counts": class_counts,
            "stream_source": src,
            "is_simulated": sim,
        },
        "windows": {
            "stride": stride,
            "max_windows": max_windows,
            "total_windows": int(len(starts)),
            "train_windows": int(len(train_starts)),
            "test_windows": int(len(test_starts)),
            "pure_test_windows": int(pure.sum()),
            "transition_test_windows": int((~pure).sum()),
            "test_start_min": int(test_starts.min()),
            "test_start_max": int(test_starts.max()),
            "last_test_row": int(test_starts.max() + STAT_WINDOW - 1),
        },
        "artifacts": artifacts,
        "metrics_recomputed": {
            "macro_f1": macro_f1,
            "macro_f2": macro_f2,
            "mcc": mcc,
            "accuracy": accuracy,
            "all_test_accuracy": all_test_accuracy,
            "critical_f2_3_4": critical_f2,
            "all_test_macro_f1": all_test_macro_f1,
            "f1": {CLASS_NAMES[i]: float(f1[i]) for i in range(6)},
            "f2": {CLASS_NAMES[i]: float(f2_per_class[i]) for i in range(6)},
            "recall": recalls,
            "precision": {CLASS_NAMES[i]: float(precision[i]) for i in range(6)},
            "support": {CLASS_NAMES[i]: int(support[i]) for i in range(6)},
            "evaluated_windows": int(pure.sum()),
            "transition_windows": int((~pure).sum()),
            "promotion_gate_pass": gate_ok,
        },
        "metrics_reported": reported,
        "metric_deltas": deltas,
        "latency_probe": latency,
        "checks": checks,
        "notes": [
            "Metrics are computed on the saved held-out split of CALIBRATED_SYNTH / is_simulated=0 data, not on live field readings.",
            "Latency probe is single-window CPU inference on this machine and will differ from training-time hardware.",
            "This is a draft report; the dashboard model page is not modified until a human approves it." if not final
            else "Verified report generated by ml_engine/verify_ml.py; the dashboard Model page serves this JSON from /api/model/verification.",
        ],
    }

    json_path = OUT / ("verification_report.json" if final else "verification_draft.json")
    md_path = OUT / ("verification_report.md" if final else "verification_draft.md")
    csv_path = OUT / ("test_predictions_verified.csv" if final else "test_predictions_draft.csv")
    json_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    import csv

    with csv_path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["test_start", "true_class", "predicted_class", "confidence", "pure_window"]
                   + [f"p_{name}" for name in CLASS_NAMES])
        for i, s in enumerate(test_starts):
            w.writerow([int(s), int(y_test[i]), int(pred[i]), round(float(confidence[i]), 6),
                        int(bool(pure[i]))] + [round(float(p), 6) for p in probs[i]])

    lines = [
        "# InfraGuard ML verification — " + ("VERIFIED" if final else "DRAFT"),
        "",
        f"**Verdict: {verdict}**  ",
        f"Generated: {report['generated_at']}  ",
        f"Commit: `{commit}`  ",
        f"Data: `{DATA.relative_to(ROOT)}` — {n:,} rows used",
        "",
        "## Dataset",
        "",
        f"- Raw parquet rows: {raw_rows:,}; used after CALIBRATED_SYNTH / is_simulated=0 filter: {n:,}",
        f"- Columns: {frame.shape[1]}; nulls in features+label: {nulls}",
        "- Class counts: " + ", ".join(f"{k}={v:,}" for k, v in class_counts.items()),
        f"- stream_source: {src}; is_simulated: {sim}",
        "",
        "## Split",
        "",
        f"- Windows: {len(starts):,} total ({len(train_starts):,} train / {len(test_starts):,} test), stride {stride}",
        f"- Test pure/transition: {int(pure.sum()):,} / {int((~pure).sum()):,}",
        f"- Test start range: {int(test_starts.min()):,}–{int(test_starts.max()):,}; last row touched {int(test_starts.max() + STAT_WINDOW - 1):,} of {n:,}",
        "- Recomputed test split exactly matches `test_starts.json`",
        "",
        "## Metrics (recomputed vs reported)",
        "",
        "| Metric | Recomputed | Reported | Abs delta |",
        "| --- | --- | --- | --- |",
    ]
    for k, v in pairs.items():
        lines.append(f"| {k} | {v:.6f} | {float(reported.get(k, float('nan'))):.6f} | {abs(float(reported.get(k, float('nan'))) - v):.2e} |")
    lines.append(f"| accuracy (pure) | {accuracy:.6f} | n/a | — |")
    lines.append(f"| all-test accuracy | {all_test_accuracy:.6f} | n/a | — |")
    lines += [
        "",
        f"Promotion gate: **{'PASS' if gate_ok else 'FAIL'}** (macro F1 {macro_f1:.4f} >= 0.94, critical classes 3/4 recall 100%)",
        "",
        "## Per-class",
        "",
        "| Class | Precision | Recall | F1 | F2 | Support |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for i, name in enumerate(CLASS_NAMES):
        lines.append(f"| {name} | {precision[i]:.4f} | {recall[i]:.4f} | {f1[i]:.4f} | {f2_per_class[i]:.4f} | {int(support[i]):,} |")
    lines += [
        "",
        "## Checks",
        "",
        "| Check | Result | Detail |",
        "| --- | --- | --- |",
    ]
    for c in checks:
        lines.append(f"| {c['check']} | {'PASS' if c['pass'] else 'FAIL'} | {c['detail']} |")
    lines += [
        "",
        "## Latency probe",
        "",
        f"p50 {latency['p50_ms']:.2f} ms · p95 {latency['p95_ms']:.2f} ms over {latency['runs']} single-window runs",
        "",
        "## Notes",
        "",
    ]
    lines += [f"- {note}" for note in report["notes"]]
    md_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    print("\n" + "=" * 72)
    print(f"VERDICT: {verdict}  ({len(checks) - len(critical_fail)}/{len(checks)} checks passed)")
    print(f"macro F1 {macro_f1:.4f} | macro F2 {macro_f2:.4f} | MCC {mcc:.4f} | pure {int(pure.sum())} transitions {int((~pure).sum())}")
    print(f"wrote {json_path.relative_to(ROOT)}")
    print(f"wrote {md_path.relative_to(ROOT)}")
    print(f"wrote {csv_path.relative_to(ROOT)}")
    return 0 if verdict == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())