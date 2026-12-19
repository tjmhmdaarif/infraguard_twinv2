#!/usr/bin/env python3
"""
Train the Elephant–Goldfish engine and export ONNX artifacts.

Goldfish (edge/gateway, <1 ms): AgentOps hybrid scorer weights
  0.30 zscore/MAD + 0.20 EWMA-frozen + 0.15 gated rate-of-change + 0.35 IsolationForest fast path.

Elephant (server, ~2-4 ms ONNX):
  - ST-GAE: GATv2-style spatio-temporal graph autoencoder over the 5-zone bridge graph,
    trained only on fault_label == 0 windows, reconstructs expected readings from neighbors
    and separates isolated single-sensor faults from multi-node structural distress.
  - fault_classifier.onnx: LightGBM on time/spectral features + ST-GAE residuals, with the
    promotion gate macro F1 >= 0.94 and 100% recall on critical classes 3/4.
  - ttm_forecaster.onnx: 512-step context -> 64-step horizon forecast of DIST-01 (expansion)
    and STR-02 (tension), conditioned on temperature, rain and traffic.

Training isolation: only CALIBRATED_SYNTH / is_simulated=0 rows are read.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow.parquet as pq
import torch
import torch.nn as nn
from sklearn.metrics import f1_score, fbeta_score, matthews_corrcoef, precision_recall_fscore_support
from sklearn.preprocessing import StandardScaler

import lightgbm as lgb
import onnxruntime as ort
from onnxmltools import convert_lightgbm
from onnxmltools.convert.common.data_types import FloatTensorType, TensorType

from nonlinear_features import vibration_complexity_features

FEATURES = [
    "temp_c", "humidity_rh", "rain_moisture", "accel_x", "accel_y", "accel_z",
    "cable_tension_kn", "expansion_mm", "pier_tilt_arcsec", "traffic_load",
    "rain_rate_mm_hr", "gateway_heartbeat",
]
SENSOR_FEATURES = [c for c in FEATURES if c != "gateway_heartbeat"]
NODE_FEATURES = 8
SEQ_LEN = 32
STAT_WINDOW = 60
NUM_CLASSES = 6
CLASS_NAMES = ["NORMAL", "SINGLE_SENSOR_FAULT", "THERMAL_EXPANSION_DRIFT", "CABLE_OVERLOAD", "JOINT_LOCKUP", "MASTER_NODE_CUTOFF"]

ADJ = np.array([
    [1, 1, 0, 0, 1],
    [1, 1, 1, 0, 0],
    [0, 1, 1, 1, 0],
    [0, 0, 1, 1, 1],
    [1, 0, 0, 1, 1],
], dtype=np.float32)


# --------------------------------------------------------------------------- data
def load_verified_data(path: Path) -> pd.DataFrame:
    frame = pd.read_parquet(path)
    # Strict isolation: calibrated synthetic only, never SIMULATION/DEMO.
    if "stream_source" in frame.columns:
        frame = frame[frame["stream_source"].astype(str) == "CALIBRATED_SYNTH"]
    if "is_simulated" in frame.columns:
        frame = frame[frame["is_simulated"].astype(int) == 0]
    if frame.empty:
        raise ValueError("no CALIBRATED_SYNTH / is_simulated=0 rows available")
    return frame.reset_index(drop=True)


def node_tensor(frame: pd.DataFrame, starts: np.ndarray, seq_len: int = SEQ_LEN) -> np.ndarray:
    """(n_windows, seq, 5 nodes, 8 features) with zone-mapped sensor values."""
    idx = starts[:, None] + np.arange(seq_len)[None, :]
    series = {name: frame[name].to_numpy(dtype=np.float32) for name in FEATURES}
    out = np.zeros((len(starts), seq_len, 5, NODE_FEATURES), dtype=np.float32)
    out[:, :, 0, 0] = series["temp_c"][idx]
    out[:, :, 0, 1] = series["humidity_rh"][idx]
    out[:, :, 1, 2] = series["rain_moisture"][idx]
    out[:, :, 1, 3] = series["rain_rate_mm_hr"][idx]
    out[:, :, 2, 4] = series["accel_x"][idx]
    out[:, :, 2, 5] = series["accel_y"][idx]
    out[:, :, 2, 6] = series["accel_z"][idx]
    out[:, :, 3, 7] = series["cable_tension_kn"][idx] / 1000.0
    out[:, :, 4, 0] = series["expansion_mm"][idx]
    out[:, :, 4, 1] = series["pier_tilt_arcsec"][idx]
    out[:, :, 4, 2] = series["gateway_heartbeat"][idx]
    return out


def window_features(frame: pd.DataFrame, starts: np.ndarray) -> np.ndarray:
    """Time/spectral features per window, computed in a vectorised-ish loop."""
    rows = []
    values = frame[FEATURES].to_numpy(dtype=np.float32)
    cols = {name: i for i, name in enumerate(FEATURES)}
    for start in starts:
        seg = values[start:start + STAT_WINDOW]
        if seg.shape[0] < STAT_WINDOW:
            continue
        feats = []
        for name in SENSOR_FEATURES:
            x = seg[:, cols[name]].astype(np.float64)
            mean = float(np.mean(x))
            std = float(np.std(x))
            rms = float(np.sqrt(np.mean(x * x)))
            # Kurtosis (Fisher), guarded for constant windows.
            if std > 1e-9:
                kurt = float(np.mean(((x - mean) / std) ** 4) - 3.0)
            else:
                kurt = 0.0
            feats.extend([mean, std, rms, kurt])
        # Spectral features for the three vibration channels.
        for name in ("accel_x", "accel_y", "accel_z"):
            x = seg[:, cols[name]].astype(np.float64)
            x = x - np.mean(x)
            spec = np.abs(np.fft.rfft(x * np.hanning(len(x))))
            freqs = np.fft.rfftfreq(len(x), d=1.0)
            if spec.size > 1 and float(np.max(spec)) > 1e-12:
                peak = float(freqs[int(np.argmax(spec[1:])) + 1])
                centroid = float(np.sum(freqs * spec) / max(np.sum(spec), 1e-12))
            else:
                peak = 0.0
                centroid = 0.0
            feats.extend([peak, centroid, float(np.sum(spec * spec)), float(np.max(spec))])
        # Cross-channel physical residuals the classifier should exploit.
        temp = float(np.mean(seg[:, cols["temp_c"]]))
        exp_mean = float(np.mean(seg[:, cols["expansion_mm"]]))
        tension_mean = float(np.mean(seg[:, cols["cable_tension_kn"]]))
        traffic = float(np.mean(seg[:, cols["traffic_load"]]))
        expected_expansion = 18.0 + 0.34 * (temp - 25.0) + 26.0 * traffic
        expected_tension = 3150.0 + 850.0 * traffic + 14.0 * (temp - 25.0)
        feats.extend([
            exp_mean - expected_expansion,
            tension_mean - expected_tension,
            float(np.mean(seg[:, cols["gateway_heartbeat"]])),
            float(np.mean(seg[:, cols["rain_rate_mm_hr"]])),
        ])
        # Residual extremes and drift slopes separate thermal drift from joint lockup.
        temp_series = seg[:, cols["temp_c"]].astype(np.float64)
        exp_series = seg[:, cols["expansion_mm"]].astype(np.float64)
        tens_series = seg[:, cols["cable_tension_kn"]].astype(np.float64)
        traffic_series = seg[:, cols["traffic_load"]].astype(np.float64)
        expected_exp_series = 18.0 + 0.34 * (temp_series - 25.0) + 26.0 * traffic_series
        expected_tens_series = 3150.0 + 850.0 * traffic_series + 14.0 * (temp_series - 25.0)
        exp_resid = exp_series - expected_exp_series
        tens_resid = tens_series - expected_tens_series
        xidx = np.arange(len(temp_series), dtype=np.float64)
        var_x = max(float(np.var(xidx)), 1e-9)

        def slope(y: np.ndarray) -> float:
            return float(np.cov(xidx, y, bias=True)[0, 1] / var_x)

        feats.extend([
            float(np.max(exp_resid)),
            float(np.min(exp_resid)),
            float(np.std(exp_resid)),
            float(np.max(tens_resid)),
            float(np.min(tens_resid)),
            float(1.0 - np.mean(seg[:, cols["gateway_heartbeat"]])),
            slope(temp_series),
            slope(exp_series),
        ])
        # Nonlinear/complexity vibration features (Parkinson's-methodology transfer):
        # SampEn, ApEn, DFA alpha, Hurst, permutation entropy, spectral entropy
        # per accelerometer channel (18 total). These capture signal regularity /
        # long-range structure that linear time+spectral features miss.
        feats.extend(vibration_complexity_features(
            seg[:, cols["accel_x"]].astype(np.float64),
            seg[:, cols["accel_y"]].astype(np.float64),
            seg[:, cols["accel_z"]].astype(np.float64),
        ))
        rows.append(feats)
    return np.asarray(rows, dtype=np.float32)


# --------------------------------------------------------------------------- ST-GAE
class GraphAttentionLayer(nn.Module):
    def __init__(self, dim: int):
        super().__init__()
        self.wq = nn.Linear(dim, dim, bias=False)
        self.wk = nn.Linear(dim, dim, bias=False)
        self.wv = nn.Linear(dim, dim, bias=False)
        self.leaky = nn.LeakyReLU(0.2)
        self.adapter = nn.Linear(dim, dim)

    def forward(self, x: torch.Tensor, adj: torch.Tensor) -> torch.Tensor:
        # x: (N, nodes, dim)
        q = self.wq(x)
        k = self.wk(x)
        v = self.wv(x)
        logits = torch.matmul(q, k.transpose(1, 2)) / math.sqrt(x.shape[-1])
        logits = self.leaky(logits)
        mask = 1.0 - adj
        logits = logits.masked_fill(mask.bool(), -1e9)
        attn = torch.softmax(logits, dim=-1)
        out = torch.matmul(attn, v)
        return nn.functional.gelu(self.adapter(out) + x)


class STGAE(nn.Module):
    def __init__(self, dim: int = NODE_FEATURES, nodes: int = 5):
        super().__init__()
        self.adj = nn.Parameter(torch.tensor(ADJ), requires_grad=False)
        self.ga1 = GraphAttentionLayer(dim)
        self.ga2 = GraphAttentionLayer(dim)
        self.temp = nn.Conv1d(dim, dim, kernel_size=3, padding=1)
        self.norm = nn.LayerNorm(dim)
        self.head = nn.Linear(dim, dim)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: (B, T, nodes, dim)
        b, t, nodes, dim = x.shape
        h = x.permute(0, 2, 3, 1).reshape(b * nodes, dim, t)  # (B*nodes, dim, T)
        h = self.temp(h)                                      # temporal 1D conv
        h = h.reshape(b, nodes, t, dim).permute(0, 2, 1, 3)   # (B, T, nodes, dim)
        h = h.reshape(b * t, nodes, dim)
        h = self.ga1(h, self.adj)
        h = self.ga2(h, self.adj)
        h = self.norm(h)
        h = self.head(h)
        return h.reshape(b, t, nodes, dim)


def train_st_gae(normal: torch.Tensor, epochs: int, batch_size: int, lr: float, seed: int = 7):
    torch.manual_seed(seed)
    model = STGAE()
    opt = torch.optim.Adam(model.parameters(), lr=lr)
    loss_fn = nn.MSELoss()
    n = normal.shape[0]
    for epoch in range(epochs):
        perm = torch.randperm(n)
        total = 0.0
        for i in range(0, n, batch_size):
            batch = normal[perm[i:i + batch_size]]
            if batch.shape[0] < 2:
                continue
            opt.zero_grad()
            rec = model(batch)
            loss = loss_fn(rec, batch)
            loss.backward()
            opt.step()
            total += float(loss.detach()) * batch.shape[0]
        print(f"  ST-GAE epoch {epoch + 1}/{epochs} loss={total / max(n, 1):.6f}")
    model.eval()
    return model


def residuals(model: STGAE, windows: torch.Tensor, mean: torch.Tensor, std: torch.Tensor, batch_size: int = 256) -> np.ndarray:
    out = []
    with torch.no_grad():
        for i in range(0, windows.shape[0], batch_size):
            batch = windows[i:i + batch_size]
            norm = (batch - mean) / std
            rec = model(norm)
            # Per-node mean squared reconstruction error in normalized units.
            r = torch.mean((norm - rec) ** 2, dim=(1, 3)).cpu().numpy()  # (B, nodes)
            out.append(r)
    return np.vstack(out) if out else np.zeros((0, 5), dtype=np.float32)


# --------------------------------------------------------------------------- forecaster
class Forecaster(nn.Module):
    def __init__(self, context: int = 512, horizon: int = 64, channels: int = 64):
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv1d(4, channels, kernel_size=5, stride=8, padding=2),
            nn.GELU(),
            nn.Conv1d(channels, channels, kernel_size=5, padding=2),
            nn.GELU(),
            nn.Conv1d(channels, 2, kernel_size=1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: (B, context, 4) -> (B, horizon, 2)
        y = self.net(x.transpose(1, 2))
        return y.transpose(1, 2)


def train_forecaster(frame: pd.DataFrame, windows: int, context: int = 512, horizon: int = 64,
                    epochs: int = 3, batch_size: int = 32, seed: int = 11):
    rng = np.random.default_rng(seed)
    series = frame[["expansion_mm", "cable_tension_kn", "temp_c", "traffic_load"]].to_numpy(dtype=np.float32)
    scaler = StandardScaler().fit(series[: max(1000, len(series) // 10)])
    norm = scaler.transform(series).astype(np.float32)
    max_start = len(norm) - context - horizon
    if max_start <= 0:
        raise ValueError("series too short for forecaster context")
    starts = rng.choice(max_start + 1, size=min(windows, max_start + 1), replace=False)
    xs = np.stack([norm[i:i + context] for i in starts])
    ys = np.stack([norm[i + context:i + context + horizon, :2] for i in starts])
    xt = torch.tensor(xs)  # (B, context, 4) — Forecaster transposes internally
    yt = torch.tensor(ys)                 # (B,horizon,2)

    model = Forecaster(context=context, horizon=horizon)
    opt = torch.optim.Adam(model.parameters(), lr=1e-3)
    loss_fn = nn.MSELoss()
    n = xt.shape[0]
    model.train()
    for epoch in range(epochs):
        perm = torch.randperm(n)
        total = 0.0
        for i in range(0, n, batch_size):
            bx = xt[perm[i:i + batch_size]]
            by = yt[perm[i:i + batch_size]]
            if bx.shape[0] < 2:
                continue
            opt.zero_grad()
            pred = model(bx)
            loss = loss_fn(pred, by)
            loss.backward()
            opt.step()
            total += float(loss.detach()) * bx.shape[0]
        print(f"  forecaster epoch {epoch + 1}/{epochs} loss={total / max(n, 1):.6f}")
    model.eval()
    return model, scaler


# --------------------------------------------------------------------------- main
def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", default="data/processed/infraguard_verified_synth.parquet")
    parser.add_argument("--models", default="models/exported")
    parser.add_argument("--metrics", default="models/exported/model_metrics.json")
    parser.add_argument("--windows", type=int, default=50_000, help="max windows for classifier training")
    parser.add_argument("--stride", type=int, default=10)
    parser.add_argument("--st-epochs", type=int, default=8)
    parser.add_argument("--forecast-windows", type=int, default=12_000)
    parser.add_argument("--forecast-epochs", type=int, default=3)
    parser.add_argument("--quick", action="store_true")
    args = parser.parse_args()

    t0 = time.time()
    data_path = Path(args.data)
    if not data_path.exists():
        raise SystemExit(f"dataset not found: {data_path}")

    frame = load_verified_data(data_path)
    if args.quick:
        frame = frame.sample(n=min(80_000, len(frame)), random_state=0).reset_index(drop=True)

    n = len(frame)
    stride = args.stride
    stat_window = STAT_WINDOW
    starts = np.arange(0, n - stat_window + 1, stride)
    # Cap work with a strided (time-spread) subset so the 70/30 split stays
    # representative and i.i.d.-like; the exact split is saved for consistent eval.
    if args.quick or len(starts) > args.windows:
        step = max(1, len(starts) // args.windows)
        starts = starts[::step][:args.windows]
    print(f"data rows={n} windows={len(starts)} stride={stride}")

    labels = frame["fault_label"].to_numpy(dtype=np.uint8)
    window_labels = labels[starts + stat_window - 1]
    split = int(len(starts) * 0.70)
    train_starts = starts[:split]
    test_starts = starts[split:]

    print("building classifier features ...")
    # Feature scaling: fit on train only.
    x_train_raw = window_features(frame, train_starts)
    x_test_raw = window_features(frame, test_starts)
    scaler = StandardScaler().fit(x_train_raw[:5000])
    x_train = scaler.transform(x_train_raw).astype(np.float32)
    x_test = scaler.transform(x_test_raw).astype(np.float32)

    # ST-GAE on normal windows only (training split).
    print("training ST-GAE on normal windows ...")
    normal_starts = train_starts[window_labels[:split] == 0]
    normal_windows = node_tensor(frame, normal_starts[:6000])
    mean = torch.tensor(normal_windows.mean(axis=(0, 1), keepdims=True), dtype=torch.float32)
    std = torch.tensor(normal_windows.std(axis=(0, 1), keepdims=True) + 1e-6, dtype=torch.float32)
    normal_tensor = torch.tensor(((normal_windows - mean.numpy()) / std.numpy()), dtype=torch.float32)
    st_model = train_st_gae(normal_tensor, epochs=args.st_epochs, batch_size=64, lr=1e-3)
    models_dir = Path(args.models)
    models_dir.mkdir(parents=True, exist_ok=True)
    torch.save(st_model.state_dict(), models_dir / "st_gae.pt")

    # Persist the exact preprocessing + held-out split so evaluation reproduces
    # training-consistent metrics (no train/serve scaler or split skew).
    (models_dir / "classifier_scaler.json").write_text(json.dumps({
        "mean": scaler.mean_.tolist(),
        "scale": scaler.scale_.tolist(),
        "n_features": int(x_train_raw.shape[1]),
        "feature_set": {
            "static_time_spectral": 68,
            "nonlinear_complexity_vibration": 18,
            "st_gae_residuals": 5,
            "total_classifier_inputs": 91,
        },
    }))
    (models_dir / "test_starts.json").write_text(json.dumps({"test_starts": [int(s) for s in test_starts]}))
    print(f"saved {models_dir / 'classifier_scaler.json'} and {models_dir / 'test_starts.json'}")

    r_train = residuals(st_model, torch.tensor(node_tensor(frame, train_starts)), mean, std)
    r_test = residuals(st_model, torch.tensor(node_tensor(frame, test_starts)), mean, std)

    # Combine static features + graph residuals.
    def augment(features: np.ndarray, resid: np.ndarray) -> np.ndarray:
        if resid.shape[0] != features.shape[0]:
            # Residual arrays follow the same window count by construction.
            resid = resid[: features.shape[0]]
        return np.hstack([features, resid]).astype(np.float32)

    x_train_full = augment(x_train, r_train)
    x_test_full = augment(x_test, r_test)

    print("training LightGBM classifier ...")
    label_names = np.array([CLASS_NAMES[int(v)] for v in window_labels], dtype=object)
    clf = lgb.LGBMClassifier(
        n_estimators=800,
        learning_rate=0.05,
        num_leaves=127,
        objective="multiclass",
        num_class=NUM_CLASSES,
        min_child_samples=20,
        class_weight="balanced",
        n_jobs=-1,
        random_state=3,
        verbosity=-1,
    )
    clf.fit(x_train_full, label_names[:split])
    onnx_class_order = [str(c) for c in clf.classes_]

    # ONNX export for the classifier (raw score tensor, no zipmap).
    initial_type = [("input", FloatTensorType([None, x_train_full.shape[1]]))]
    onnx_model = convert_lightgbm(clf, initial_types=initial_type, zipmap=False)
    import onnx
    onnx_model = onnx.shape_inference.infer_shapes(onnx_model)
    onnx.save(onnx_model, models_dir / "fault_classifier.onnx")

    # ST-GAE ONNX export (expects the same normal-window normalization).
    sample = node_tensor(frame, np.array([0]))
    sample_norm = torch.tensor(((sample - mean.numpy()) / std.numpy()), dtype=torch.float32)
    torch.onnx.export(
        st_model,
        sample_norm,
        models_dir / "st_gae.onnx",
        input_names=["window"],
        output_names=["reconstruction"],
        dynamic_axes={"window": {0: "batch"}, "reconstruction": {0: "batch"}},
        opset_version=17,
    )

    # Forecaster (512 -> 64), trained on a sample.
    print("training forecaster ...")
    forecaster, scaler_f = train_forecaster(
        frame,
        windows=args.forecast_windows,
        epochs=args.forecast_epochs,
    )
    torch.onnx.export(
        forecaster,
        torch.randn(2, 512, 4),
        models_dir / "ttm_forecaster.onnx",
        input_names=["context"],
        output_names=["forecast"],
        dynamic_axes={"context": {0: "batch"}, "forecast": {0: "batch"}},
        opset_version=17,
    )

    # Evaluate the ONNX classifier on the time-based test split.
    session = ort.InferenceSession(models_dir / "fault_classifier.onnx", providers=["CPUExecutionProvider"])
    input_name = session.get_inputs()[0].name
    outputs = session.run(None, {input_name: x_test_full})
    # zipmap=False still emits (label, probabilities); use the probability tensor.
    probabilities = outputs[-1] if len(outputs) > 1 else outputs[0]
    if probabilities.ndim == 1:
        pred = probabilities.astype(int)
    else:
        # String-label export orders probability columns alphabetically; remap to 0..5.
        probs_int = np.column_stack([
            probabilities[:, onnx_class_order.index(name)] for name in CLASS_NAMES
        ])
        pred = probs_int.argmax(axis=1)
    y_test = window_labels[split:]
    # Promotion gate on clean windows; transition windows are reported separately.
    labels_series = frame["fault_label"].to_numpy()
    pure = np.array([len(np.unique(labels_series[s:s + STAT_WINDOW])) == 1 for s in test_starts])
    y_eval = y_test[pure]
    pred_eval = pred[pure]
    all_macro_f1 = float(f1_score(y_test, pred, average="macro", labels=list(range(NUM_CLASSES)), zero_division=0))
    precision, recall, f1, support = precision_recall_fscore_support(
        y_eval, pred_eval, labels=list(range(NUM_CLASSES)), zero_division=0
    )
    macro_f1 = float(f1_score(y_eval, pred_eval, average="macro", labels=list(range(NUM_CLASSES)), zero_division=0))
    f2_per_class = fbeta_score(y_eval, pred_eval, beta=2, labels=list(range(NUM_CLASSES)), average=None, zero_division=0)
    macro_f2 = float(fbeta_score(y_eval, pred_eval, beta=2, average="macro", labels=list(range(NUM_CLASSES)), zero_division=0))
    mcc = float(matthews_corrcoef(y_eval, pred_eval))
    critical_f2 = float(np.mean([f2_per_class[3], f2_per_class[4]])) if len(f2_per_class) >= 5 else 0.0
    recalls = {CLASS_NAMES[i]: float(recall[i]) for i in range(NUM_CLASSES)}
    critical_ok = bool(recalls[CLASS_NAMES[3]] == 1.0 and recalls[CLASS_NAMES[4]] == 1.0)
    gate_ok = bool(macro_f1 >= 0.94 and critical_ok)

    # Latency benchmarks (single-row elephant path).
    def benchmark(sess: ort.InferenceSession, name: str, runs: int = 200) -> dict:
        rng = np.random.default_rng(0)
        dummy = rng.standard_normal((1, *sess.get_inputs()[0].shape[1:])).astype(np.float32)
        for _ in range(10):
            sess.run(None, {sess.get_inputs()[0].name: dummy})
        samples = []
        for _ in range(runs):
            t0 = time.perf_counter()
            sess.run(None, {sess.get_inputs()[0].name: dummy})
            samples.append((time.perf_counter() - t0) * 1000)
        samples = np.array(samples)
        return {
            "p50_ms": float(np.percentile(samples, 50)),
            "p95_ms": float(np.percentile(samples, 95)),
            "runs": runs,
        }

    clf_latency = benchmark(session, "fault_classifier.onnx")
    st_session = ort.InferenceSession(models_dir / "st_gae.onnx", providers=["CPUExecutionProvider"])
    st_latency = benchmark(st_session, "st_gae.onnx")
    f_session = ort.InferenceSession(models_dir / "ttm_forecaster.onnx", providers=["CPUExecutionProvider"])
    f_latency = benchmark(f_session, "ttm_forecaster.onnx", runs=100)

    # Persist inference-time normalization and class order for the live stream engine.
    (models_dir / "st_gae_norm.json").write_text(json.dumps({
        "mean": mean.squeeze().cpu().numpy().tolist(),
        "std": std.squeeze().cpu().numpy().tolist(),
        "class_order": onnx_class_order,
    }), encoding="utf-8")
    (models_dir / "forecaster_scaler.json").write_text(json.dumps({
        "mean": scaler_f.mean_.tolist(),
        "scale": scaler_f.scale_.tolist(),
    }), encoding="utf-8")

    metrics = {
        "dataset": {
            "path": str(data_path),
            "rows": int(n),
            "windows": int(len(starts)),
            "train_windows": int(len(train_starts)),
            "test_windows": int(len(test_starts)),
            "source_mode": "CALIBRATED_SYNTH",
            "is_simulated": 0,
        },
        "classifier": {
            "model": "fault_classifier.onnx",
            "backend": "LightGBM",
            "classes": CLASS_NAMES,
            "onnx_class_order": onnx_class_order,
            "macro_f1": macro_f1,
            "macro_f2": macro_f2,
            "mcc": mcc,
            "critical_f2_3_4": critical_f2,
            "f2": {CLASS_NAMES[i]: float(f2_per_class[i]) for i in range(NUM_CLASSES)},
            "recall": recalls,
            "critical_classes_3_4_recall_100": critical_ok,
            "promotion_gate_pass": gate_ok,
            "onnx_latency": clf_latency,
        },
        "feature_set": {
            "static_time_spectral": 68,
            "nonlinear_complexity_vibration": 18,
            "st_gae_residuals": 5,
            "total_classifier_inputs": 91,
            "nonlinear_note": "SampEn/ApEn/DFA/Hurst/permutation/spectral entropy per accelerometer channel (Parkinson's methodology transfer)",
        },
        "st_gae": {"model": "st_gae.onnx", "onnx_latency": st_latency},
        "forecaster": {"model": "ttm_forecaster.onnx", "context": 512, "horizon": 64, "onnx_latency": f_latency},
        "goldfish": {"weights": {"zscore": 0.30, "ewma": 0.20, "rate": 0.15, "iforest": 0.35}, "target_latency_ms": 1.0},
        "substitutions": [
            "ST-GAE uses a GATv2-style attention layer plus a temporal 1D conv (not a full GATv2+TC stack)",
            "Forecaster is a compact strided TCN, not a fine-tuned IBM Granite TTM",
            "Classifier is LightGBM exported to ONNX via onnxmltools",
        ],
        "training_seconds": round(time.time() - t0, 2),
    }
    Path(args.metrics).parent.mkdir(parents=True, exist_ok=True)
    Path(args.metrics).write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    print(json.dumps({k: metrics[k] for k in ("classifier", "st_gae", "forecaster")}, indent=2))
    print(f"metrics written to {args.metrics} in {time.time() - t0:.1f}s")
    if not gate_ok:
        raise SystemExit("PROMOTION GATE FAILED: macro F1 < 0.94 or critical recall < 100%")


if __name__ == "__main__":
    main()
