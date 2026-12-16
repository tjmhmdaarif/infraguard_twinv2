"""Small local HTTP bridge for supplementary ONNX models.

Run from the ML workspace with INFRAGUARD_REAL_DATA_MODELS=1. Binds only to
127.0.0.1 by default; expose remotely only behind an authenticated private
network/proxy. Z24 is excluded because its held-out group gate failed.
"""
from __future__ import annotations

import argparse
import hmac
import json
import math
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from ml_engine.real_data_inference import RealDataModels

MAX_BODY = 64 * 1024
MAX_BATCH = 32
MODELS = {
    "/v1/network": ("classify_network", 19),
    "/v1/antwerp": ("localize_antwerp", 89),
    "/v1/sdnet": ("classify_sdnet_features", 44),
}


def valid_feature_matrix(value: Any, width: int) -> bool:
    return (
        isinstance(value, list) and 1 <= len(value) <= MAX_BATCH and
        all(isinstance(row, list) and len(row) == width and
            all(type(item) in (int, float) and math.isfinite(item) for item in row)
            for row in value)
    )


class Handler(BaseHTTPRequestHandler):
    server_version = "InfraGuardAuxML/1"

    def _send(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path != "/health":
            self._send(404, {"error": "not_found"})
            return
        self._send(200, {"ok": True, "enabled": getattr(self.server, "models").enabled,
                         "models": list(MODELS)})

    def do_POST(self) -> None:
        token = os.getenv("AUXILIARY_ML_TOKEN", "")
        if token:
            auth = self.headers.get("Authorization", "")
            supplied = auth[7:] if auth.startswith("Bearer ") else ""
            if not hmac.compare_digest(supplied.encode(), token.encode()):
                self._send(401, {"error": "unauthorized"})
                return
        model = MODELS.get(self.path)
        if not model:
            self._send(404, {"error": "unknown_model"})
            return
        method, width = model
        if not getattr(self.server, "models").enabled:
            self._send(503, {"error": "auxiliary_models_disabled"})
            return
        try:
            length = int(self.headers.get("Content-Length", "-1"))
        except ValueError:
            length = -1
        if length < 0 or length > MAX_BODY:
            self._send(413, {"error": "invalid_body_size"})
            return
        try:
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict) or set(body) != {"features"}:
                raise ValueError("body must contain only features")
            features = body["features"]
            if not valid_feature_matrix(features, width):
                raise ValueError(f"features must be 1-{MAX_BATCH} rows of {width} finite numbers")
            output = getattr(getattr(self.server, "models"), method)(features)
            self._send(200, {"results": output})
        except ValueError as exc:
            self._send(400, {"error": "invalid_features", "detail": str(exc)[:240]})
        except FileNotFoundError as exc:
            self._send(503, {"error": "model_artifact_missing", "detail": str(exc)[:240]})
        except RuntimeError as exc:
            self._send(503, {"error": "auxiliary_models_disabled", "detail": str(exc)[:240]})
        except Exception:
            self._send(500, {"error": "inference_failed"})

    def log_message(self, fmt: str, *args: Any) -> None:
        if os.getenv("AUX_ML_ACCESS_LOG", "0") == "1":
            super().log_message(fmt, *args)


class AuxServer(ThreadingHTTPServer):
    daemon_threads = True
    models: RealDataModels


def serve(host: str = "127.0.0.1", port: int = 8101) -> None:
    external_bind = host not in {"127.0.0.1", "localhost", "::1"}
    if external_bind and not os.getenv("AUXILIARY_ML_TOKEN", "").strip():
        raise RuntimeError("External binds require AUXILIARY_ML_TOKEN")
    server = AuxServer((host, port), Handler)
    server.models = RealDataModels()
    if external_bind:
        print("WARNING: auxiliary model server is externally bound; put it behind TLS/private-network controls.")
    print(f"Auxiliary ML API listening at http://{host}:{port}; enabled={server.models.enabled}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default=os.getenv("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8101")))
    args = parser.parse_args()
    serve(args.host, args.port)


if __name__ == "__main__":
    main()
