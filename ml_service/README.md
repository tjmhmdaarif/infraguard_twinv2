# InfraGuard auxiliary model service (free Render/Web Service)

Serves the production-baseline real-data ONNX models over HTTP:

- `POST /v1/network` — 19 raw features
- `POST /v1/antwerp` — 89 raw features
- `POST /v1/sdnet` — 44 engineered features

Body: `{"features": [[...], ...]}` (1–32 rows, finite numbers).
Response: `{"results": [...]}`.

## Run locally

```bash
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt
set AUXILIARY_ML_TOKEN=change-me
set INFRAGUARD_REAL_DATA_MODELS=1
.venv/Scripts/python.exe -m ml_engine.real_data_http --host 127.0.0.1 --port 8101
```

On Linux/Render:

```bash
python -m pip install -r requirements.txt
INFRAGUARD_REAL_DATA_MODELS=1 AUXILIARY_ML_TOKEN="$TOKEN" \
  python -m ml_engine.real_data_http --host 0.0.0.0 --port "$PORT"
```

`HOST`/`PORT` env vars are also honored. External binds require
`AUXILIARY_ML_TOKEN`; the Node proxy must send the same bearer token.

## Files

- `ml_engine/real_data_inference.py` — ONNX wrappers and preprocessing.
- `ml_engine/real_data_http.py` — HTTP boundary with shape/batch/auth limits.
- `models/exported/` — network, Antwerp latitude/longitude, SDNET baseline.
- `reports/network_preprocessing.json` — train-only network scaler/feature order.

Z24 and the research CNN are intentionally excluded.
