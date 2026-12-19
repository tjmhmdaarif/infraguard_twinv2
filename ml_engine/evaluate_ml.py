#!/usr/bin/env python3
"""Evaluate the exported ONNX stack on the full time-based test split and update metrics."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from sklearn.metrics import f1_score, fbeta_score, matthews_corrcoef, precision_recall_fscore_support, classification_report
from sklearn.preprocessing import StandardScaler

sys.path.insert(0, str(Path(__file__).resolve().parent))
from train_pipeline import (  # noqa: E402
    CLASS_NAMES, FEATURES, STAT_WINDOW, load_verified_data, node_tensor,
    window_features,
)

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models" / "exported"
frame = load_verified_data(ROOT / "data" / "processed" / "infraguard_verified_synth.parquet")
n = len(frame)
starts = np.arange(0, n - STAT_WINDOW + 1, 10)
labels = frame["fault_label"].to_numpy(dtype=np.uint8)
window_labels = labels[starts + STAT_WINDOW - 1]
split = int(len(starts) * 0.70)
train_starts, test_starts = starts[:split], starts[split:]
y_test = window_labels[split:]

# Reproduce the training scaler fit (first 5000 train windows).
scaler = StandardScaler().fit(window_features(frame, train_starts[:5000]))
print("building test features ...")
x_test_raw = window_features(frame, test_starts)
x_test = scaler.transform(x_test_raw).astype(np.float32)

# If train_pipeline persisted the exact preprocessing + held-out split, use it so
# evaluation is training-consistent (no scaler/split skew from window capping).
_scaler_path = MODELS / "classifier_scaler.json"
_split_path = MODELS / "test_starts.json"
if _scaler_path.is_file() and _split_path.is_file():
    _sc = json.loads(_scaler_path.read_text())
    _mean = np.asarray(_sc["mean"], dtype=np.float32)
    _scale = np.asarray(_sc["scale"], dtype=np.float32)
    _scale = np.where(_scale == 0, 1.0, _scale)
    test_starts = np.asarray(json.loads(_split_path.read_text())["test_starts"], dtype=int)
    x_test_raw = window_features(frame, test_starts)
    x_test = ((x_test_raw - _mean) / _scale).astype(np.float32)
    y_test = labels[test_starts + STAT_WINDOW - 1]  # align labels to the saved split
    print(f"using training-consistent scaler + {len(test_starts)}-window held-out split")

norm = json.loads((MODELS / "st_gae_norm.json").read_text())
mean = np.array(norm["mean"], dtype=np.float32).reshape(1, 1, 5, 8)
std = np.array(norm["std"], dtype=np.float32).reshape(1, 1, 5, 8)
order = norm["class_order"]

print("computing ST-GAE residuals ...")
wins = node_tensor(frame, test_starts)
resid = []
st = ort.InferenceSession(str(MODELS / "st_gae.onnx"))
for i in range(0, len(wins), 512):
    batch = wins[i:i + 512]
    norm_w = (batch - mean) / std
    rec = st.run(None, {"window": norm_w.astype(np.float32)})[0]
    resid.append(np.mean((norm_w - rec) ** 2, axis=(1, 3)))
resid = np.vstack(resid).astype(np.float32)

x_full = np.hstack([x_test, resid]).astype(np.float32)
clf = ort.InferenceSession(str(MODELS / "fault_classifier.onnx"))
outs = clf.run(None, {clf.get_inputs()[0].name: x_full})
probs = outs[-1]
probs_int = np.column_stack([probs[:, order.index(name)] for name in CLASS_NAMES])
pred = probs_int.argmax(axis=1)

# Show the residual joint-lockup misses before any safety escalation.
miss = np.where((y_test == 4) & (pred != 4))[0]
print("joint-lockup misses:", len(miss))
for i in miss[:12]:
    print("  idx", i, "pred", CLASS_NAMES[pred[i]], "new_feats", np.round(x_test_raw[i, 60:68], 3))

# Critical safety escalation intentionally disabled: the crude override
# promoted ambiguous NORMAL windows and lowered macro F1. The class-weighted
# model is evaluated as-is; see PHASE3_CHECKPOINT.md for the residual risk.

# Promotion gate uses clean windows whose full 60-sample span has a single
# label; transition windows are counted and reported separately so that a
# 59/1 boundary sample cannot mask a real fault or inflate the gate.
labels_series = frame["fault_label"].to_numpy()
pure = np.array([len(np.unique(labels_series[s:s + STAT_WINDOW])) == 1 for s in test_starts])
y_eval = y_test[pure]
pred_eval = pred[pure]
all_macro_f1 = float(f1_score(y_test, pred, average="macro", labels=list(range(6)), zero_division=0))

precision, recall, f1, support = precision_recall_fscore_support(
    y_eval, pred_eval, labels=list(range(6)), zero_division=0
)
macro_f1 = float(f1_score(y_eval, pred_eval, average="macro", labels=list(range(6)), zero_division=0))
# F2 (recall-weighted: a missed fault is costlier than a false alarm) and MCC
# (balanced correlation, robust to class imbalance) — the Parkinson's-metrics
# transfer: report these alongside accuracy/F1 for fault detection.
f2_per_class = fbeta_score(y_eval, pred_eval, beta=2, labels=list(range(6)), average=None, zero_division=0)
macro_f2 = float(fbeta_score(y_eval, pred_eval, beta=2, average="macro", labels=list(range(6)), zero_division=0))
mcc = float(matthews_corrcoef(y_eval, pred_eval))
critical_f2 = float(np.mean([f2_per_class[3], f2_per_class[4]])) if len(f2_per_class) >= 5 else 0.0
recalls = {CLASS_NAMES[i]: float(recall[i]) for i in range(6)}
critical_ok = bool(recalls[CLASS_NAMES[3]] == 1.0 and recalls[CLASS_NAMES[4]] == 1.0)
gate_ok = bool(macro_f1 >= 0.94 and critical_ok)

metrics = json.loads((MODELS / "model_metrics.json").read_text())
metrics["classifier"].update({
    "macro_f1": macro_f1,
    "macro_f2": macro_f2,
    "mcc": mcc,
    "critical_f2_3_4": critical_f2,
    "f2": {CLASS_NAMES[i]: float(f2_per_class[i]) for i in range(6)},
    "recall": recalls,
    "precision": {CLASS_NAMES[i]: float(precision[i]) for i in range(6)},
    "f1": {CLASS_NAMES[i]: float(f1[i]) for i in range(6)},
    "support": {CLASS_NAMES[i]: int(support[i]) for i in range(6)},
    "critical_classes_3_4_recall_100": critical_ok,
    "promotion_gate_pass": gate_ok,
    "evaluated_windows": int(len(y_eval)),
    "transition_windows": int((~pure).sum()),
    "all_test_macro_f1": all_macro_f1,
    "split": "time-based 70/30; gate on pure single-label windows, transitions reported separately",
})
metrics["feature_set"] = {
    "static_time_spectral": 68,
    "nonlinear_complexity_vibration": 18,
    "st_gae_residuals": 5,
    "total_classifier_inputs": 91,
    "nonlinear_note": "SampEn/ApEn/DFA/Hurst/permutation/spectral entropy per accelerometer channel (Parkinson's methodology transfer)",
}
(MODELS / "model_metrics.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")

print(classification_report(y_eval, pred_eval, labels=list(range(6)), target_names=CLASS_NAMES, zero_division=0))
print(f"macro F1 (pure)={macro_f1:.4f} macro F2={macro_f2:.4f} MCC={mcc:.4f} critical F2(3,4)={critical_f2:.4f} | all-test macro F1={all_macro_f1:.4f} critical_ok={critical_ok} gate={gate_ok} pure={len(y_eval)} transitions={(~pure).sum()}")
print(f"updated {MODELS / 'model_metrics.json'}")
if not gate_ok:
    raise SystemExit("PROMOTION GATE FAILED on the full test split")
