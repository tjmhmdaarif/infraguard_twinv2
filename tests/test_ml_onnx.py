import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import pytest
import subprocess

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ML = ROOT if (ROOT / "ml_engine").exists() and (ROOT / "models" / "exported").exists() else ROOT.parent.parent / "infraguard_ml"
ML = Path(os.environ.get("INFRA_GUARD_ML_DIR", str(DEFAULT_ML)))
MODELS = ML / "models" / "exported"

onnxruntime = pytest.importorskip("onnxruntime")


def session(name: str):
    return onnxruntime.InferenceSession(str(MODELS / name), providers=["CPUExecutionProvider"])


def bench(sess, runs: int = 100) -> tuple[float, float]:
    inp = sess.get_inputs()[0]
    shape = inp.shape
    dummy = np.random.randn(1, *shape[1:]).astype(np.float32)
    for _ in range(10):
        sess.run(None, {inp.name: dummy})
    samples = []
    for _ in range(runs):
        t0 = time.perf_counter()
        sess.run(None, {inp.name: dummy})
        samples.append((time.perf_counter() - t0) * 1000)
    return float(np.percentile(samples, 50)), float(np.percentile(samples, 95))


def test_artifacts_exist():
    for name in (
        "fault_classifier.onnx",
        "st_gae.onnx",
        "ttm_forecaster.onnx",
        "st_gae_norm.json",
        "forecaster_scaler.json",
        "model_metrics.json",
    ):
        assert (MODELS / name).exists(), f"missing {name}"


def test_promotion_gate_and_classifier_latency():
    metrics = json.loads((MODELS / "model_metrics.json").read_text())
    clf = metrics["classifier"]
    assert clf["macro_f1"] >= 0.94, clf["macro_f1"]
    assert clf["critical_classes_3_4_recall_100"] is True
    assert clf["promotion_gate_pass"] is True
    # p50 must hit the <5 ms edge/gateway budget; p95 absorbs CPU scheduler jitter.
    assert clf["onnx_latency"]["p50_ms"] < 5.0
    assert clf["onnx_latency"]["p95_ms"] < 20.0


def test_st_gae_shape_and_latency():
    sess = session("st_gae.onnx")
    out = sess.run(None, {"window": np.random.randn(1, 32, 5, 8).astype(np.float32)})[0]
    assert out.shape == (1, 32, 5, 8)
    p50, p95 = bench(sess)
    assert p50 < 5.0
    assert p95 < 20.0


def test_forecaster_shape():
    sess = session("ttm_forecaster.onnx")
    out = sess.run(None, {"context": np.random.randn(1, 512, 4).astype(np.float32)})[0]
    assert out.shape == (1, 64, 2)


def test_classifier_output_is_six_class_probabilities():
    sess = session("fault_classifier.onnx")
    n_features = sess.get_inputs()[0].shape[1]
    out = sess.run(None, {sess.get_inputs()[0].name: np.random.randn(4, n_features).astype(np.float32)})
    probs = out[-1]
    assert probs.shape[0] == 4
    assert probs.shape[1] == 6
    assert np.allclose(probs.sum(axis=1), 1.0, atol=1e-3)


def test_training_data_isolation(tmp_path):
    sys.path.insert(0, str(ML / "ml_engine"))
    from train_pipeline import load_verified_data

    import pandas as pd

    mixed = pd.DataFrame(
        {
            "stream_source": ["CALIBRATED_SYNTH", "SIMULATION", "DEMO", "CALIBRATED_SYNTH"],
            "is_simulated": [0, 1, 0, 0],
            "temp_c": [20.0, 999.0, 1.0, 21.0],
        }
    )
    path = tmp_path / "mixed.parquet"
    mixed.to_parquet(path)
    clean = load_verified_data(path)
    assert len(clean) == 2
    assert set(clean["stream_source"]) == {"CALIBRATED_SYNTH"}
    assert (clean["is_simulated"] == 0).all()
    assert 999.0 not in set(clean["temp_c"])


def test_sync_stream_inference_returns_onnx_prediction():
    """A synthetic calibrated reading must yield an ONNX-backed fault prediction.

    Covers P3-3: /api/ml/sync-stream must replace `deterministic_pipeline` with the
    ONNX backend and return model predictions. The inference script is exercised
    directly here; the HTTP path degrades gracefully when Python is unavailable.
    """
    script = ML / "ml_engine" / "run_sync_inference.py"
    assert script.is_file(), f"missing {script}"
    readings = [
        {"sensor_id": "SEN-01", "calibrated_value": 45.0},
        {"sensor_id": "SEN-08", "calibrated_value": 48.0},
    ]
    proc = subprocess.run(
        [sys.executable, str(script)],
        input=json.dumps({"readings": readings}),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0, proc.stderr
    out = json.loads(proc.stdout)
    assert out["backend"] == "onnx"
    assert out["prediction"] in {
        "NORMAL", "SINGLE_SENSOR_FAULT", "THERMAL_EXPANSION_DRIFT",
        "CABLE_OVERLOAD", "JOINT_LOCKUP", "MASTER_NODE_CUTOFF",
    }
    assert 0 <= out["class_id"] < 6
    assert len(out["probabilities"]) == 6
    assert abs(sum(out["probabilities"]) - 1.0) < 1e-6
