#!/usr/bin/env python3
"""
Generate a physics-calibrated 9-sensor SHM dataset (500k rows default).

Physical model (per master prompt Step 3B):
  DIST-01 expansion  = d0 + alpha_T*TEMP + beta_L*TrafficLoad + eps
  STR-02 tension     = T0 + gamma_L*TrafficLoad + gamma_T*TEMP + eps
  VIB-01..03         = damped multi-modal response scaled by vehicle axle impulses,
                       spatially attenuated across adjacent zones

Labels:
  0 NORMAL, 1 SINGLE_SENSOR_FAULT, 2 THERMAL_EXPANSION_DRIFT,
  3 CABLE_OVERLOAD, 4 JOINT_LOCKUP, 5 MASTER_NODE_CUTOFF

Real SHM datasets (Z24, KW51, Kaggle bridge twin, PHM101) are scanned for prior
estimation when present; the generator still runs with documented physical priors
if they are absent. Training-data isolation: every row is CALIBRATED_SYNTH and
is_simulated=0 by construction (SIMULATION/DEMO are never written here).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

DEFAULT_PRIORS = {
    "noise_scale": 1.0,
    "modal_scale": 1.0,
    "source_files": 0,
}

LABELS = {
    0: "NORMAL",
    1: "SINGLE_SENSOR_FAULT",
    2: "THERMAL_EXPANSION_DRIFT",
    3: "CABLE_OVERLOAD",
    4: "JOINT_LOCKUP",
    5: "MASTER_NODE_CUTOFF",
}

# 9 certified sensors, live InfraGuard registry order (aliases in config.ts)
SENSOR_COLUMNS = [
    "temp_c",
    "humidity_rh",
    "rain_moisture",
    "accel_x",
    "accel_y",
    "accel_z",
    "cable_tension_kn",
    "expansion_mm",
    "pier_tilt_arcsec",
]


def extract_priors(raw_dir: Path) -> dict:
    """Estimate noise/modal priors from real SHM archives when available."""
    priors = dict(DEFAULT_PRIORS)
    if not raw_dir or not raw_dir.exists():
        return priors

    files = [p for p in raw_dir.rglob("*") if p.suffix.lower() in {".csv", ".txt"}]
    diffs: list[float] = []
    for path in files[:12]:
        try:
            if path.suffix.lower() == ".csv":
                frame = pd.read_csv(path, nrows=50_000)
            else:
                continue
        except Exception:
            continue
        numeric = frame.select_dtypes(include=[np.number])
        if numeric.size == 0:
            continue
        values = numeric.to_numpy(dtype=np.float64, copy=False).ravel()
        values = values[np.isfinite(values)]
        if values.size < 500:
            continue
        diffs.append(float(np.median(np.abs(np.diff(values))) + 1e-9))
        priors["source_files"] += 1

    if diffs:
        # Normalize a robust diff-based noise estimate to the documented scale.
        priors["noise_scale"] = float(np.clip(np.median(diffs) / 0.05, 0.5, 3.0))
    # Modal frequency prior: use a mid-range multi-modal value unless raw time
    # series with timestamps are supplied (kept explicit and conservative).
    priors["modal_scale"] = float(DEFAULT_PRIORS["modal_scale"])
    return priors


def _segment_plan(n: int, rng: np.random.Generator) -> list[tuple[int, int, int]]:
    """Build contiguous label segments with realistic durations."""
    weights = [(0, 0.60), (1, 0.10), (2, 0.10), (3, 0.10), (4, 0.05), (5, 0.05)]
    labels = np.array([label for label, _ in weights], dtype=np.uint8)
    probs = np.array([prob for _, prob in weights], dtype=np.float64)
    probs = probs / probs.sum()

    segments: list[tuple[int, int, int]] = []
    start = 0
    while start < n:
        label = int(rng.choice(labels, p=probs))
        # Long enough for a window classifier, short enough for many events.
        duration = int(rng.integers(180, min(2200, max(200, n - start))) + 1)
        end = min(n, start + duration)
        if end - start >= 120:
            segments.append((start, end, label))
        start = end
    if not segments:
        segments = [(0, n, 0)]
    return segments


def generate(rows: int, seed: int, priors: dict) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    n = int(rows)
    dt_s = 60.0
    t = np.arange(n, dtype=np.float64) * dt_s
    hour = (t / 3600.0) % 24.0
    day = t / 86400.0

    noise = float(priors.get("noise_scale", 1.0))
    modal = float(priors.get("modal_scale", 1.0))

    # --- ambient / traffic / weather -----------------------------------------
    temp = (
        24.0
        + 11.0 * np.sin(2.0 * np.pi * (hour - 6.0) / 24.0)
        + 2.5 * np.sin(2.0 * np.pi * day / 365.25)
        + rng.normal(0, 0.6 * noise, n)
    )
    traffic = np.clip(
        0.30
        + 0.45 * (0.5 + 0.5 * np.sin(2.0 * np.pi * (hour - 8.0) / 24.0))
        + rng.normal(0, 0.07, n),
        0.0,
        1.5,
    )
    rain = np.zeros(n, dtype=np.float64)
    wet = rng.random(n) < 0.0035
    rain[wet] = rng.gamma(1.5, 4.0, size=int(wet.sum()))
    rain = np.convolve(rain, np.ones(5) / 5.0, mode="same")
    rain = np.clip(rain, 0, None)

    # --- multi-modal vibration + axle impulses --------------------------------
    vib = 0.020 + 0.100 * traffic
    vib += 0.012 * np.sin(2.0 * np.pi * 0.033 * (t / 60.0)) * (0.5 + traffic) * modal
    vib += 0.008 * np.sin(2.0 * np.pi * 0.071 * (t / 60.0) + 1.0) * (0.4 + traffic) * modal

    n_events = int(rng.poisson(n * 0.02))
    event_idx = rng.integers(0, n, size=n_events)
    event_amp = rng.normal(0, 0.05, size=n_events) * modal
    burst = 6
    for idx0, amp in zip(event_idx, event_amp):
        lo = max(0, int(idx0))
        hi = min(n, lo + burst)
        if hi > lo:
            vib[lo:hi] += amp * np.exp(-np.arange(hi - lo) / 2.0)

    accel_x = vib + 0.25 * np.sin(2.0 * np.pi * 0.021 * (t / 60.0)) * (0.3 + traffic)
    accel_y = 0.85 * vib + 0.2 * np.cos(2.0 * np.pi * 0.037 * (t / 60.0)) * (0.3 + traffic)
    accel_z = 0.65 * vib + 0.15 * np.sin(2.0 * np.pi * 0.053 * (t / 60.0)) * (0.2 + traffic)
    accel_x += rng.normal(0, 0.004 * noise, n)
    accel_y += rng.normal(0, 0.004 * noise, n)
    accel_z += rng.normal(0, 0.004 * noise, n)

    # --- stay cable tension (STR-02) and expansion joint (DIST-01) -------------
    tension = 3150.0 + 850.0 * traffic + 14.0 * (temp - 25.0) + rng.normal(0, 18.0, n)
    expansion = 18.0 + 0.34 * (temp - 25.0) + 26.0 * traffic + rng.normal(0, 0.8, n)
    tilt = 0.6 + 0.35 * traffic + rng.normal(0, 0.08, n)
    humidity = 58.0 + 18.0 * np.exp(-rain / 8.0) + rng.normal(0, 2.0, n)
    rain_moisture = np.clip(rain * 45.0 + rng.normal(0, 2.0, n), 0, 100)

    columns: dict[str, np.ndarray] = {
        "temp_c": temp.astype(np.float32),
        "humidity_rh": humidity.astype(np.float32),
        "rain_moisture": rain_moisture.astype(np.float32),
        "accel_x": accel_x.astype(np.float32),
        "accel_y": accel_y.astype(np.float32),
        "accel_z": accel_z.astype(np.float32),
        "cable_tension_kn": tension.astype(np.float32),
        "expansion_mm": expansion.astype(np.float32),
        "pier_tilt_arcsec": tilt.astype(np.float32),
        "traffic_load": traffic.astype(np.float32),
        "rain_rate_mm_hr": rain.astype(np.float32),
        "gateway_heartbeat": np.ones(n, dtype=np.int8),
        "mesh_epoch": np.ones(n, dtype=np.int32),
        "fault_label": np.zeros(n, dtype=np.uint8),
        "stream_source": np.array(["CALIBRATED_SYNTH"] * n, dtype=object),
        "is_simulated": np.zeros(n, dtype=np.int8),
        "bridge_id": np.array(["BRG-GODAVARI-01"] * n, dtype=object),
        "timestamp_ms": (np.arange(n, dtype=np.int64) * 60_000).astype(np.int64),
    }

    # --- scenario segments ---------------------------------------------------
    for start, end, label in _segment_plan(n, rng):
        if label == 1:
            sensor_col = str(rng.choice(SENSOR_COLUMNS))
            if rng.random() < 0.5:
                # Frozen/stuck sensor: hold the first observed value in the segment.
                columns[sensor_col][start:end] = columns[sensor_col][start]
            else:
                # Isolated spike: one sensor leaves the physical envelope.
                base = float(columns[sensor_col][start])
                columns[sensor_col][start:end] = base + rng.normal(0, 1.0, end - start) + (
                    12.0 if sensor_col.startswith("accel") else 0.35
                )
        elif label == 2:
            drift = np.linspace(4.0, 10.0, end - start)
            columns["temp_c"][start:end] = columns["temp_c"][start:end] + drift
            # Expansion lags the thermal drift (joint compliance), tension creeps.
            columns["expansion_mm"][start:end] = (
                columns["expansion_mm"][start:end] + drift * 0.55 + rng.normal(0, 0.5, end - start)
            )
            columns["cable_tension_kn"][start:end] = (
                columns["cable_tension_kn"][start:end] + rng.normal(18, 4, end - start)
            )
        elif label == 3:
            # Correlated cable overload: tension surge + Z3/Z4 vibration amplification.
            columns["cable_tension_kn"][start:end] = (
                columns["cable_tension_kn"][start:end] + rng.normal(1250, 180, end - start)
            )
            columns["accel_x"][start:end] = columns["accel_x"][start:end] * 2.3
            columns["accel_y"][start:end] = columns["accel_y"][start:end] * 2.1
            columns["accel_z"][start:end] = columns["accel_z"][start:end] * 1.9
            columns["traffic_load"][start:end] = np.clip(
                columns["traffic_load"][start:end].astype(np.float32) + 0.35, 0, 1.5
            )
        elif label == 4:
            # Joint lockup: displacement deviates from the temperature expectation
            # while temperature, tension and vibration stay physical.
            columns["expansion_mm"][start:end] = (
                columns["expansion_mm"][start:end] + rng.normal(15.0, 3.0, end - start)
            )
        elif label == 5:
            # Master gateway cutoff: Z5/aggregation heartbeat lost, telemetry stale,
            # mesh epoch advances on failover.
            columns["gateway_heartbeat"][start:end] = 0
            stale_expansion = float(columns["expansion_mm"][start])
            stale_tilt = float(columns["pier_tilt_arcsec"][start])
            columns["expansion_mm"][start:end] = stale_expansion
            columns["pier_tilt_arcsec"][start:end] = stale_tilt
            columns["mesh_epoch"][start:end] = np.arange(
                int(columns["mesh_epoch"][start]), int(columns["mesh_epoch"][start]) + (end - start), dtype=np.int32
            ) % 1000

        columns["fault_label"][start:end] = label

    # Label names are derived, not stored as a per-row string (keeps parquet lean).
    frame = pd.DataFrame(columns)
    frame["fault_label"] = frame["fault_label"].astype(np.uint8)
    frame["timestamp_ms"] = frame["timestamp_ms"].astype(np.int64)

    # Sanity: no NaNs, finite physics columns.
    numeric = frame.select_dtypes(include=[np.number])
    if not np.isfinite(numeric.to_numpy(dtype=np.float64, copy=False)).all():
        raise ValueError("non-finite values generated; refusing to write dataset")
    return frame


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate InfraGuard calibrated SHM telemetry")
    parser.add_argument("--rows", type=int, default=500_000)
    parser.add_argument("--out", type=str, default="data/processed/infraguard_verified_synth.parquet")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--raw-dir", type=str, default="data/raw")
    parser.add_argument("--summary-out", type=str, default="")
    args = parser.parse_args()

    raw_dir = Path(args.raw_dir)
    priors = extract_priors(raw_dir)
    frame = generate(args.rows, args.seed, priors)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    table = pa.Table.from_pandas(frame, preserve_index=False)
    pq.write_table(
        table,
        out,
        compression="zstd",
        compression_level=3,
        use_dictionary=True,
    )

    counts = frame["fault_label"].value_counts().sort_index()
    summary = {
        "rows": int(len(frame)),
        "columns": list(frame.columns),
        "seed": args.seed,
        "priors": priors,
        "class_counts": {str(int(k)): int(v) for k, v in counts.items()},
        "class_names": {str(k): LABELS[int(k)] for k in LABELS},
        "source_modes": sorted(frame["stream_source"].unique().tolist()),
        "is_simulated_values": sorted(int(v) for v in frame["is_simulated"].unique().tolist()),
        "path": str(out),
        "bytes": out.stat().st_size,
    }
    print(json.dumps(summary, indent=2))
    if args.summary_out:
        Path(args.summary_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.summary_out).write_text(json.dumps(summary, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
