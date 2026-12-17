"""Window inference service (HTTP, localhost:8102).

Loads the exported 91-input fault classifier + ST-GAE autoencoder ONCE and exposes
POST /predict {window: [[60 rows x 12 FEATURES], ...]} -> per-window predictions.

This mirrors ml_engine/evaluate_ml.py inference exactly (86 static window features
-> StandardScaler -> hstack 5 ST-GAE residuals -> 91-input ONNX classifier), so the
live 3D twin uses the SAME validated model/features as the offline evaluation.

Run: python3 ml_engine/window_service.py  (serves 127.0.0.1:8102)
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import onnxruntime as ort
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_pipeline import FEATURES, window_features, node_tensor  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "models", "exported"))
CLASS_NAMES = ["NORMAL", "SINGLE_SENSOR_FAULT", "THERMAL_EXPANSION_DRIFT",
               "CABLE_OVERLOAD", "JOINT_LOCKUP", "MASTER_NODE_CUTOFF"]


def _load():
    norm = json.loads(open(os.path.join(ROOT, "st_gae_norm.json")).read())
    scaler = json.loads(open(os.path.join(ROOT, "classifier_scaler.json")).read())
    st = ort.InferenceSession(os.path.join(ROOT, "st_gae.onnx"), providers=["CPUExecutionProvider"])
    clf = ort.InferenceSession(os.path.join(ROOT, "fault_classifier.onnx"), providers=["CPUExecutionProvider"])
    mean = np.array(norm["mean"], dtype=np.float32).reshape(1, 1, 5, 8)
    std = np.array(norm["std"], dtype=np.float32).reshape(1, 1, 5, 8)
    order = norm["class_order"]
    sm = np.array(scaler["mean"], dtype=np.float32)
    ss = np.array(scaler["scale"], dtype=np.float32)
    ss = np.where(ss == 0, 1.0, ss)
    return st, clf, mean, std, order, sm, ss


_ST, _CLF, _MEAN, _STD, _ORDER, _SM, _SS = _load()
_CLF_IN = _CLF.get_inputs()[0].name


def predict_windows(rows_list):
    """rows_list: list of (60 x 12) float arrays -> list of result dicts."""
    out = []
    for rows in rows_list:
        arr = np.asarray(rows, dtype=np.float32)
        if arr.ndim != 2 or arr.shape[0] < 60 or arr.shape[1] != len(FEATURES):
            out.append(None)
            continue
        arr = arr[:60]
        df = pd.DataFrame(arr, columns=FEATURES)
        starts = np.array([0])
        f86 = window_features(df, starts)[0]  # 86 static (68 + 18 nonlinear)
        wins = node_tensor(df, starts)  # (1, 32, 5, 8)
        norm_w = (wins - _MEAN) / _STD
        rec = _ST.run(None, {"window": norm_w.astype(np.float32)})[0]
        resid = np.mean((norm_w - rec) ** 2, axis=(1, 3))  # (1,5) ST-GAE residual
        x86 = (f86 - _SM) / _SS
        x91 = np.concatenate([x86, resid[0]]).astype(np.float32)[None, :]
        outs = _CLF.run(None, {_CLF_IN: x91})
        probs = outs[-1]  # (1,6) model order
        probs_int = np.column_stack([probs[:, _ORDER.index(c)] for c in CLASS_NAMES])[0]  # (6,) CLASS_NAMES order
        pred = int(np.argmax(probs_int))
        out.append({
            "prediction": CLASS_NAMES[pred],
            "class_id": pred,
            "probabilities": [float(p) for p in probs_int],
            "confidence": float(np.max(probs_int)),
        })
    return out


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path.rstrip("/") != "/predict":
            return self._send(404, {"error": "post to /predict"})
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length) or b"{}")
            windows = data.get("window") or data.get("windows") or []
            if isinstance(windows, dict):  # allow {"window": [[...]]} single
                windows = windows.get("window", [])
            if windows and np.asarray(windows[0]).ndim == 1:
                windows = [windows]  # single 2-D window -> list of one
            results = predict_windows(windows)
            self._send(200, {"results": results})
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": str(e)})

    def do_GET(self):
        if self.path.rstrip("/") == "/health":
            self._send(200, {"ok": True, "model": "fault_classifier.onnx (91 inputs)", "classes": CLASS_NAMES})
        else:
            self._send(404, {"error": "GET /health"})

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    port = int(os.environ.get("WINDOW_SERVICE_PORT", "8102"))
    print(f"window inference service on 127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()