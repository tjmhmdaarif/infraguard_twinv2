"""Pure inference feature functions (NO heavy training dependencies).

Mirrors the pure parts of ml_engine/train_pipeline.py (FEATURES, node_tensor,
window_features) so the HTTP window service can run with only numpy/onnxruntime/
pandas installed -- no torch/lightgbm/onnxmltools/pyarrow/sklearn needed at
inference time. Training/evaluation still use train_pipeline (unchanged); these
functions are copied verbatim from it and verified equivalent (see tests).
"""
import numpy as np
import pandas as pd

from nonlinear_features import vibration_complexity_features  # pure numpy, ~9ms/window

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
CLASS_NAMES = ["NORMAL", "SINGLE_SENSOR_FAULT", "THERMAL_EXPANSION_DRIFT",
               "CABLE_OVERLOAD", "JOINT_LOCKUP", "MASTER_NODE_CUTOFF"]

ADJ = np.array([
    [1, 1, 0, 0, 1],
    [1, 1, 1, 0, 0],
    [0, 1, 1, 1, 0],
    [0, 0, 1, 1, 1],
    [1, 0, 0, 1, 1],
], dtype=np.float32)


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
    """Time/spectral features per window (86 static = 68 + 18 nonlinear)."""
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
            if std > 1e-9:
                kurt = float(np.mean(((x - mean) / std) ** 4) - 3.0)
            else:
                kurt = 0.0
            feats.extend([mean, std, rms, kurt])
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
        feats.extend(vibration_complexity_features(
            seg[:, cols["accel_x"]].astype(np.float64),
            seg[:, cols["accel_y"]].astype(np.float64),
            seg[:, cols["accel_z"]].astype(np.float64),
        ))
        rows.append(feats)
    return np.asarray(rows, dtype=np.float32)
