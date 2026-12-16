"""Opt-in inference wrapper for supplementary real-data models.

These models do not replace the calibrated synthetic six-class classifier.
Set INFRAGUARD_REAL_DATA_MODELS=1 to enable. Their predictions are
network-traffic characterization, coarse Antwerp location, or SDNET image
benchmark outputs only. Z24 is intentionally omitted from promotion APIs due
its failed grouped generalization gate.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort


NETWORK_CLASSES = [
    "Join request",
    "Data uplink",
    "Other (no valid LoRaWAN uplink header)",
]


class RealDataModels:
    def __init__(self, root: Path | str | None = None):
        self.root = Path(root) if root else Path(
            os.getenv("INFRAGUARD_ML_ROOT") or Path(__file__).resolve().parent.parent
        )
        self.enabled = os.getenv("INFRAGUARD_REAL_DATA_MODELS", "0").strip().lower() in {
            "1", "true", "yes", "on"
        }
        self.models_dir = self.root / "models" / "exported"
        self._sessions: dict[str, ort.InferenceSession] = {}
        self._network_mean: np.ndarray | None = None
        self._network_scale: np.ndarray | None = None

    def _require_enabled(self) -> None:
        if not self.enabled:
            raise RuntimeError("supplementary real-data models are disabled")

    def _session(self, filename: str) -> ort.InferenceSession:
        self._require_enabled()
        path = self.models_dir / filename
        if not path.is_file():
            raise FileNotFoundError(f"Required model artifact missing: {path}")
        if filename not in self._sessions:
            self._sessions[filename] = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        return self._sessions[filename]

    @staticmethod
    def _matrix(values: Any, features: int, model_name: str) -> np.ndarray:
        x = np.asarray(values, dtype=np.float32)
        if x.ndim == 1:
            x = x.reshape(1, -1)
        if x.ndim != 2 or x.shape[1] != features:
            raise ValueError(f"{model_name} expects a 2D matrix with {features} features")
        if not np.isfinite(x).all():
            raise ValueError(f"{model_name} features must be finite")
        return np.ascontiguousarray(x, dtype=np.float32)

    def _network_scaler(self) -> tuple[np.ndarray, np.ndarray]:
        if self._network_mean is None:
            path = self.root / "reports" / "network_preprocessing.json"
            if not path.is_file():
                raise FileNotFoundError(f"Required preprocessing metadata missing: {path}")
            data = json.loads(path.read_text(encoding="utf-8"))
            self._network_mean = np.asarray(data["mean"], dtype=np.float32)
            self._network_scale = np.asarray(data["scale"], dtype=np.float32)
            if self._network_mean.shape != (19,) or self._network_scale.shape != (19,):
                raise ValueError("network preprocessing metadata must contain 19 means/scales")
            self._network_scale[self._network_scale == 0] = 1.0
        assert self._network_scale is not None
        return self._network_mean, self._network_scale

    def classify_network(self, raw_features: Any) -> list[dict[str, Any]]:
        """Classify rows using raw (pre-StandardScaler) 19-feature values."""
        raw = self._matrix(raw_features, 19, "network model")
        mean, scale = self._network_scaler()
        x = (raw - mean) / scale
        sess = self._session("network_message_class.onnx")
        output = sess.run(None, {sess.get_inputs()[0].name: x})
        probs = np.asarray(output[-1], dtype=np.float64)
        if probs.shape != (len(raw), 3) or not np.isfinite(probs).all():
            raise ValueError("network model returned invalid probability shape/data")
        labels = probs.argmax(axis=1)
        return [{"class_id": int(i), "class_name": NETWORK_CLASSES[int(i)],
                 "probabilities": probs[n].tolist()} for n, i in enumerate(labels)]

    def localize_antwerp(self, raw_features: Any) -> list[dict[str, float]]:
        """Estimate coordinates from raw 89-feature Antwerp fingerprint rows."""
        x = self._matrix(raw_features, 89, "Antwerp model")
        lat_sess = self._session("antwerp_lat.onnx")
        lon_sess = self._session("antwerp_lon.onnx")
        lat = lat_sess.run(None, {lat_sess.get_inputs()[0].name: x})[0].reshape(-1)
        lon = lon_sess.run(None, {lon_sess.get_inputs()[0].name: x})[0].reshape(-1)
        if not np.isfinite(lat).all() or not np.isfinite(lon).all():
            raise ValueError("Antwerp model returned non-finite coordinates")
        return [{"latitude": float(a), "longitude": float(b)} for a, b in zip(lat, lon)]

    def classify_sdnet_features(self, features: Any) -> list[dict[str, Any]]:
        """Classify 44 engineered image features; 0=non-cracked, 1=cracked."""
        x = self._matrix(features, 44, "SDNET model")
        sess = self._session("sdnet_crack_classifier.onnx")
        output = sess.run(None, {sess.get_inputs()[0].name: x})
        probs = np.asarray(output[-1], dtype=np.float64)
        if probs.shape != (len(x), 2) or not np.isfinite(probs).all():
            raise ValueError("SDNET model returned invalid probability shape/data")
        labels = probs.argmax(axis=1)
        return [{"class_id": int(i), "class_name": "cracked" if i else "non_cracked",
                 "probabilities": probs[n].tolist()} for n, i in enumerate(labels)]
