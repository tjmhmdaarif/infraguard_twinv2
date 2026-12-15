# InfraGuard Elephant–Goldfish ML Engine

Physics-calibrated 9-sensor structural-health telemetry, a dual-horizon
Goldfish (edge) / Elephant (server) AI engine, and exported ONNX artifacts.

## Dataset

`ml_engine/generate_calibrated_data.py` produces
`data/processed/infraguard_verified_synth.parquet` (500,000 rows, ZSTD, float32)
from coupled 9-sensor physics:

- `DIST-01` expansion: `18 + 0.34*(TEMP-25) + 26*traffic + eps`
- `STR-02` tension: `3150 + 850*traffic + 14*(TEMP-25) + eps`
- `VIB-01..03`: damped multi-modal response (0.033/0.071 cycles/sample) plus
  sparse axle-impulse bursts, with the three channels physically correlated.
- Ambient diurnal temperature, traffic, rain, humidity and expansion-joint
  behaviour provide the NORMAL baseline.

Labels (per window, using the last sample of the 60-sample window):

| Label | Name | Signature |
| --- | --- | --- |
| 0 | NORMAL | diurnal thermal + varying traffic/weather |
| 1 | SINGLE_SENSOR_FAULT | one sensor frozen or spiked; neighbours physical |
| 2 | THERMAL_EXPANSION_DRIFT | gradual heat-induced shift, expansion lags |
| 3 | CABLE_OVERLOAD | correlated vibration + stay-cable tension > 4200 kN |
| 4 | JOINT_LOCKUP | expansion deviates from the temperature expectation |
| 5 | MASTER_NODE_CUTOFF | gateway heartbeat lost, Z5 telemetry stale, epoch advances |

`SIMULATION`/`DEMO` rows are never written here; the training loader additionally
filters `stream_source == 'CALIBRATED_SYNTH' AND is_simulated == 0` (strict
isolation).

Real SHM archives (Kaggle bridge twin, Z24, PHM101) are scanned by
`extract_priors` for noise/modal scaling when present; the generator runs with
documented priors without them. KW51 Zenodo is optional.

## Training

```bash
python ml_engine/train_pipeline.py \
  --data data/processed/infraguard_verified_synth.parquet \
  --models models/exported \
  --windows 50000 --st-epochs 8 --forecast-windows 12000 --forecast-epochs 3
```

Outputs in `models/exported/`:

- `fault_classifier.onnx` — LightGBM on 68 time/spectral features + 5 ST-GAE
  node residuals. The ONNX probability columns are alphabetically ordered
  (`onnx_class_order` in `st_gae_norm.json`); remap before argmax.
- `st_gae.onnx` — GATv2-style graph attention over the 5-zone ring plus a
  temporal 1D conv; trained **only** on `fault_label == 0` windows; input
  `(batch, 32, 5, 8)`, output reconstruction. Inputs must be normalized with
  `st_gae_norm.json`.
- `ttm_forecaster.onnx` — strided TCN, 512-step context → 64-step horizon for
  expansion/tension conditioned on temperature/traffic (4-channel input).
- `st_gae_norm.json` — per-node/feature normalization and ONNX class order.
- `forecaster_scaler.json` — standardization for the forecaster's 4 series.
- `model_metrics.json` — full-test metrics, promotion gate, latency, substitutions.

Goldfish (edge, target <1 ms) uses the AgentOps hybrid weights:
`0.30*zscore/MAD + 0.20*EWMA-frozen + 0.15*gated rate + 0.35*IsolationForest`.

Promotion gate: macro F1 ≥ 0.94 and 100% recall on critical classes 3/4 on the
full time-based 30% test split. `ml_engine/evaluate_ml.py` re-evaluates the
exported ONNX stack and updates `model_metrics.json`.

## Known substitutions / constraints

- ST-GAE is a GATv2-**style** attention layer plus a temporal conv, not a full
  GATv2+TC stack.
- The forecaster is a compact strided TCN, not a fine-tuned IBM Granite TTM.
- CPU-only inference; no GPU/edge hardware was available in this environment.
- No live ESP32/LoRa hardware bridge was attached; the mesh and override paths
  are covered by deterministic tests and the simulated calibrated stream.
- ONNX p50 single-row latency is sub-millisecond; p95 absorbs OS scheduler
  jitter on this workstation (see metrics).

## Reproduce

```bash
python ml_engine/generate_calibrated_data.py --rows 500000
python ml_engine/train_pipeline.py
python ml_engine/evaluate_ml.py
pytest tests/test_ml_onnx.py -v
pytest tests/test_infraguard_e2e.py -v
```
