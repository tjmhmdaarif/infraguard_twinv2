#!/usr/bin/env python3
"""Best-effort ONNX fault classification for live calibrated stream readings.

Reads JSON on stdin: { readings: [{ sensor_id, calibrated_value }] }

Builds a 73-dim feature vector by mapping available sensor calibrated values
into their FEATURES positions (indices 0-11). The window-statistic and
ST-GAE-residual positions (12-72) are zero-filled because point readings do
not carry the 60-sample window used in training; treat the output as a
best-effort live signal, not a replacement for the window-based offline gate.

Prints JSON: { backend, prediction, class_id, probabilities, features_used, note }
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import onnxruntime as ort

FEATURES = [
    "temp_c", "humidity_rh", "rain_moisture", "accel_x", "accel_y", "accel_z",
    "cable_tension_kn", "expansion_mm", "pier_tilt_arcsec", "traffic_load",
    "rain_rate_mm_hr", "gateway_heartbeat",
]
# sensor_id -> index into FEATURES (per server/config.ts SENSOR_REGISTRY)
SENSOR_TO_FEATURE = {
    "SEN-01": 0,   # temp_c
    "SEN-02": 1,   # humidity_rh
    "SEN-03": 2,   # rain_moisture
    "SEN-04": 3,   # accel_x
    "SEN-05": 4,   # accel_y
    "SEN-06": 5,   # accel_z
    "SEN-07": 6,   # cable_tension_kn
    "SEN-08": 7,   # expansion_mm
    "SEN-09": 8,   # pier_tilt_arcsec
}
CLASS_NAMES = [
    "NORMAL", "SINGLE_SENSOR_FAULT", "THERMAL_EXPANSION_DRIFT",
    "CABLE_OVERLOAD", "JOINT_LOCKUP", "MASTER_NODE_CUTOFF",
]
# fault_classifier.onnx emits probabilities in onnx_class_order; remap to CLASS_NAMES.
ONNX_CLASS_ORDER = [
    "CABLE_OVERLOAD", "JOINT_LOCKUP", "MASTER_NODE_CUTOFF", "NORMAL",
    "SINGLE_SENSOR_FAULT", "THERMAL_EXPANSION_DRIFT",
]


def main() -> None:
    data = json.load(sys.stdin)
    readings = data.get("readings") or []
    vec = np.zeros(len(FEATURES), dtype=np.float32)
    used = 0
    for r in readings:
        idx = SENSOR_TO_FEATURE.get(r.get("sensor_id"))
        if idx is None:
            continue
        v = r.get("calibrated_value")
        if v is None:
            v = r.get("raw_value")
        try:
            v = float(v)
        except (TypeError, ValueError):
            continue
        if not np.isfinite(v):
            continue
        vec[idx] = v
        used += 1

    # Build the classifier input vector. Point readings only carry the raw sensor
    # values (positions 0-11); the window-statistic and ST-GAE-residual positions
    # are zero-filled because point readings do not carry the 60-sample window used
    # in training. Input width is read from the model so it matches the current
    # feature set (68 static + 18 nonlinear/complexity vibration + 5 ST-GAE residuals).
    root = os.path.dirname(os.path.abspath(__file__))
    model = os.path.join(root, "..", "models", "exported", "fault_classifier.onnx")
    sess = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
    n_features = sess.get_inputs()[0].shape[1]
    x = np.zeros(int(n_features), dtype=np.float32)
    x[: len(FEATURES)] = vec
    inp = sess.get_inputs()[0].name
    raw = np.asarray(sess.run(None, {inp: x.reshape(1, -1)})[-1], dtype=np.float64).reshape(-1)
    if raw.shape[0] == len(CLASS_NAMES):
        probs = raw
    else:
        # Model emits in ONNX_CLASS_ORDER; reorder to CLASS_NAMES.
        order = [ONNX_CLASS_ORDER.index(name) for name in CLASS_NAMES]
        probs = raw[order]
    probs = probs / max(float(probs.sum()), 1e-12)
    class_id = int(np.argmax(probs))
    result = {
        "backend": "onnx",
        "prediction": CLASS_NAMES[class_id] if class_id < len(CLASS_NAMES) else str(class_id),
        "class_id": class_id,
        "probabilities": [float(p) for p in probs.tolist()],
        "features_used": used,
        "note": "point-reading feature vector; training used 60-sample window statistics",
    }
    print(json.dumps(result))


if __name__ == "__main__":
    main()
