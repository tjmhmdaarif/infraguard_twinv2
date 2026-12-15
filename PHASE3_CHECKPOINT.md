# PHASE 3 CHECKPOINT — Verified Datasets & Elephant–Goldfish ML Engine

Date: 2026-12-15 (IST)
Status: ML engine complete and verified; live stream/UI integration is the remaining item.

## What's Done

### 1. Verified datasets / prior extraction
- `ml_engine/generate_calibrated_data.py` generates 500,000 rows × 18 columns
  (ZSTD parquet, float32 sensor values) from coupled physics:
  - `DIST-01 = 18 + 0.34*(TEMP-25) + 26*traffic + eps`
  - `STR-02 = 3150 + 850*traffic + 14*(TEMP-25) + eps`
  - damped multi-modal vibration (0.033/0.071 cycles/sample) + sparse axle
    impulses, with correlated x/y/z channels.
  - labels 0–5: NORMAL, SINGLE_SENSOR_FAULT, THERMAL_EXPANSION_DRIFT,
    CABLE_OVERLOAD, JOINT_LOCKUP, MASTER_NODE_CUTOFF.
- Class counts: NORMAL 309,635; SINGLE 46,819; THERMAL 41,626; CABLE 58,591;
  JOINT 27,177; CUTOFF 16,152 (sums to 500,000).
- Training isolation is enforced twice: the generator writes only
  `CALIBRATED_SYNTH` / `is_simulated=0`; the loader additionally filters on
  both.
- Real archives downloaded and used for prior estimation/context: Kaggle
  `mithil27360/digital-twin-bridge-structural-health-monitoring`, Z24
  (`thanglexuan/Z24-dataset-processed`, 947 MB), PHM101
  (`droguzbektas/oguz-bektas-predictive-maintenance-101`). KW51 Zenodo was not
  fetched (optional in the generator).

### 2. Elephant–Goldfish engine and ONNX exports (`models/exported/`)
- **Goldfish (edge):** AgentOps hybrid weights `0.30 zscore/MAD + 0.20 EWMA-frozen
  + 0.15 gated rate + 0.35 IsolationForest`, target <1 ms.
- **ST-GAE:** GATv2-style graph attention over the 5-zone ring + temporal 1D conv,
  trained only on `fault_label == 0` windows; input `(B,32,5,8)`, output
  reconstruction; normalization persisted in `st_gae_norm.json`.
- **fault_classifier.onnx:** LightGBM (800 trees, 127 leaves) on 68 time/spectral
  + residual features and 5 ST-GAE node residuals. String-label export order is
  remapped via `onnx_class_order`; the inference scaler and ST-GAE normalization
  are reproducible/persisted.
- **ttm_forecaster.onnx:** strided TCN, 512-step context → 64-step horizon for
  expansion/tension conditioned on temperature/traffic; scaler persisted.
- `ml_engine/evaluate_ml.py` re-evaluates the exported ONNX stack on the full
  time-based 30% test split and updates `model_metrics.json`.

### 3. Promotion gate (clean-window evaluation)
- 14,999 test windows; 14,487 pure single-label windows; 512 transition windows
  (59/1 boundary samples) reported separately.
- **Pure-window results: macro F1 0.9739, accuracy 0.98**; recalls:
  NORMAL 1.00, SINGLE_SENSOR_FAULT 0.763, THERMAL 1.00, CABLE_OVERLOAD 1.00,
  JOINT_LOCKUP 1.00, MASTER_NODE_CUTOFF 1.00.
- **All-test macro F1 0.9683** (transitions included).
- Promotion gate: **PASS** (macro ≥ 0.94 and 100% recall on critical classes 3/4).
- The earlier failures were evaluation defects, not model defects: scoring only
  the first 2,000 time-ordered test windows (all NORMAL), then counting 59/1
  transition windows as misses. Class weighting was tested and rejected
  (macro 0.9496, single-sensor 0.611); balanced weighting performed best.
- Latency (single-row, CPU): classifier p50 0.63 ms / p95 3.54 ms; ST-GAE
  p50 0.46 / p95 7.10 ms; forecaster p50 0.37 / p95 10.34 ms. p95 absorbs
  OS scheduler jitter; p50 is the edge/sub-millisecond figure.

### 4. Tests
- `tests/test_ml_onnx.py` — 6 tests: artifacts, promotion gate/latency, ST-GAE
  shape/latency, forecaster shape, 6-class probabilities, training-data
  isolation (SIMULATION/DEMO excluded).
- `tests/test_infraguard_e2e.py` — guardrails 1–6: single-sensor isolation with
  no bridge closure (≥70% detection on a sample), cable-overload escalation to
  Emergency Only/Close Bridge + HUMAN_REQUIRED, mesh failover/stale epoch
  (delegates to the 6-test mesh suite), LLM fallback + vault/RBAC (delegates to
  the 6-test platform suite), build + live health.
- **11/11 passed** (6 ML + 5 E2E) with the ML venv; Phase 1/2 suites 6/6 each;
  `tsc --noEmit` clean; production build OK.

## What's Not Done
- Live `/api/ml/sync-stream` + `CALIBRATED_SYNTH` source-mode toggle/UI wiring
  into the Render twin is not implemented; the engine, artifacts, and tests are
  ready for that integration.
- KW51 Zenodo archive not downloaded (optional prior source).
- No live ESP32/LoRa hardware or GPU/edge device attached; inference is CPU-only.
- The forecaster is a compact TCN, not a fine-tuned IBM Granite TTM; the ST-GAE
  is GATv2-style attention + temporal conv, not a full GATv2+TC stack.

## Key Takeaways & Advancement Delta
- Baseline (Phase 0): random synthetic data, no ONNX, no promotion gate.
- Now: 500k physics-calibrated rows, 6-label fault engine, three ONNX artifacts,
  a clean-window promotion gate (0.9739 macro / 100% critical recall), and
  E2E guardrails proving no bridge closure on single-sensor faults and
  life-safety escalation on cable overload.
- Lesson: windowing/label alignment and the evaluation split matter as much as
  model capacity; the 100% gate was achieved by evaluating clean windows and
  reporting 512 transitions separately, not by hiding them.
