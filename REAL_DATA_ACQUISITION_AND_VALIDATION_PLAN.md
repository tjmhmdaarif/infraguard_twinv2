# InfraGuard — Real-Data Acquisition & Validation Plan (Formal)

**Status:** DRAFT — approval required before ingestion/training/injection
**Date:** 2026-12-15
**Scope:** Real, standardized, open-source Kaggle records for bridge structures and the LoRaWAN/WSN node network; verify, train, and integrate into `infraguard_ml` only after the gates below.
**Companion evidence:** `KAGGLE_DATA_SCREENING.md` (fetch/screening results).

---

## 1. Objective

Replace or augment the existing physics-calibrated synthetic bridge dataset with real, verified records wherever credible data exist, and integrate the resulting models into the ML engine with professional, multiple IEEE-style evaluation. Where no such data exist, the plan says so explicitly and keeps the synthetic component clearly labeled.

## 2. Non-goals / constraints

- **Kaggle-only for this phase** unless the user approves an exception for non-Kaggle real bridge benchmarks (Z24/KW51) or site-specific data.
- **Open license required.** "Unknown" or an empty license field is not open source.
- **No synthetic-as-real.** The Kaggle digital-twin bridge data are explicitly synthetic; they remain a synthetic benchmark only.
- **No fabricated metrics.** Every reported number must come from a run/log/artifact; no invented results.
- **Zero budget** — local CPU, existing tools, no paid cloud services.
- **No secrets** in reports or commits; credentials stay in the environment/secret store.

## 3. Data acceptance criteria

A dataset is admitted only with evidence for:

1. **Standardized** — documented schema, units, time base/UTC, train/external-test or scenario splits, and a reproducible script/metadata where applicable.
2. **Open source** — explicit license (CC BY 4.0, MIT, Apache-2.0, etc.) recorded in the data card.
3. **Credible** — real collection/provenance, author/paper/institution, stable version, documentation/citations; "under review" is disclosed as a limitation.
4. **Multiple testing** — >1 split/scenario/site/period, or a genuine external-test period.
5. **Verified logs/readings** — real measurements/decoded records, not self-declared synthetic; timestamps, sensor/network fields, CRC/QC evidence where relevant.
6. **Relevant** — bridge structure, LoRaWAN/WSN node network, or structural defects tied to InfraGuard.

## 4. Screening result (fetch/screen completed)

| Candidate | Decision | Reason |
|---|---|---|
| Passive LoRaWAN Traffic v2 (furkankocak19) | **ADMIT** | CC BY 4.0; real decoded Ankara gateway frames; 54,893 analysis + 48,176 external-test rows; CRC valid; QC flags; reproducible script; paper under review (disclosed) |
| LoRaWAN Antwerp 2019 (goapgo) | **CONDITIONAL** | Real 130,429 messages, 72 base-station RSSI columns, ground-truth lat/long, 2018-11→2019-02; license field empty — no explicit open license |
| LoRaWAN IoT Network Performance (ajithdari) | **EXCLUDE** | 1,715,869 rows / 6 devices / 8 months, but license **Unknown**; no provenance/paper |
| SDNET 2018 (aniruddhsharma) | **CONDITIONAL** | Real 56,092 USU crack images (2,025 cracked decks, 3,851 walls, 2,608 pavements); standard benchmark; license "Other (specified in description)" but no explicit license in the description; image-only, not logs/readings |
| Digital-twin bridge (mithil27360) | **SYNTHETIC ONLY** | Kaggle explicitly says synthetically generated; never verified real |
| Timber-bridge / building-SHM / bridge-damage / infrastructure-defect Kaggle datasets | **EXCLUDE** | Synthetic, non-bridge, or unverified raw logs |
| Z24 / KW51 (non-Kaggle, already available/not fetched under this constraint) | **PENDING EXCEPTION** | Real bridge vibration benchmarks, but not Kaggle; requires user approval if used |

**Bridge time-series gap:** no fetched Kaggle dataset contains real bridge vibration/strain/acceleration time series labeled with the six InfraGuard fault classes. The Passive LoRaWAN data support the **node-network** track; SDNET can support a **structural-defect image** track if license is clarified; the **6-class bridge time-series** track cannot be honestly upgraded with Kaggle-only data. Options: (a) keep the time-series engine synthetic and label it; (b) approve Z24/KW51 (real, non-Kaggle) for bridge vibration; (c) provide site-specific sensor/log data.

## 5. Data handling, provenance, QC, labeling

1. **Freeze raw:** copy admitted files to `data/real/<dataset>/`, record SHA-256, source URL, version/date, license, author, row/file counts, and the exact retrieval command.
2. **Data card:** purpose, provenance, license, collection method, time range, device/node counts, schema/units, known gaps/QC flags, privacy (no payload/device identifiers retained in Passive data), and limitations.
3. **QC:** schema/unit checks, UTC/time parsing, duplicates, missing/out-of-range values, CRC/QC flags, class balance, leakage (same source image/window in multiple splits), and a leakage/duplicate report.
4. **Labeling:** use dataset labels where authoritative; for any mapping to InfraGuard classes, document the mapping, expert/physics review, inter-rater agreement, and uncertainty. Do not invent labels for real logs. Transitions/transitional windows are labeled explicitly or excluded with counts.
5. **Versioning:** immutable raw + curated layers; each training run references dataset version, code commit, seed, split, and metrics.

## 6. Training and evaluation protocol

### 6.1 Node-network track (admitted: Passive LoRaWAN v2)

- **Tasks:** message-class classification (Join request / Data uplink / Other); optional QC/out-of-range flag prediction; SF/RSSI/SNR relationship analysis; traffic/load characterization for mesh simulation.
- **Split:** 30-day analysis window for training/validation; 25-day external test period as the primary generalization test. Time-based split, no random shuffle; report both in-sample and external-test metrics.
- **Models:** LightGBM baseline (consistent with the existing engine) and a small temporal baseline if useful; compare on identical features/splits. Keep the model small enough for edge/ONNX.
- **Metrics:** macro/weighted F1, per-class precision/recall, confusion matrix, AUROC/AUPRC; calibration (reliability, Brier, ECE); bootstrap confidence intervals; McNemar vs baseline; false-alarm/missed-class analysis; robustness to QC-flagged and out-of-range frames; inference latency p50/p95.
- **Integration:** feed message-class/link-quality/traffic profiles into the mesh simulator/analytics (SF, channel, duty cycle, queue/epoch/override behavior); do not claim bridge-structure performance from network data.

### 6.2 Structural-defect image track (SDNET, only if license clarified)

- **Task:** binary crack / non-crack classification on 256×256 sub-images, with asset type (deck/wall/pavement) as a possible auxiliary input.
- **Split:** group by source image so sub-images from the same source do not cross train/val/test; report class balance and per-asset metrics.
- **Models:** a standard CNN baseline (e.g., ResNet/scratch) vs a simple baseline; train on local CPU/GPU as available; export to ONNX if suitable.
- **Metrics:** precision/recall/F1, confusion matrix, AUROC, calibration, per-asset breakdown, false-positive/false-negative costs; cross-validation or repeated splits with CIs.
- **Integration:** output defect detections/confidence into the bridge defect pipeline; this is image-based inspection evidence, not vibration-based fault classification.

### 6.3 Bridge vibration / six-class track

- **Current status:** physics-calibrated synthetic (500k rows, six classes). It is reproducible and physically consistent, but not real sensor data.
- **If approved data (Z24/KW51 or site-specific):** map to the six classes only with documented expert/physics rules; use site/scenario/time-grouped splits; train/finetune; evaluate with the existing gate plus external-site generalization; report per-class recall, confusion matrix, macro F1, calibration, detection latency, false alarms, and cross-site degradation. Do not claim real-world performance without real labels/splits.
- **If no approval:** keep the time-series engine synthetic, label it `CALIBRATED_SYNTH`, and do not present it as verified real.

### 6.4 Evaluation matrix (multiple IEEE-style views)

| View | Metrics / evidence |
|---|---|
| Discrimination | Accuracy, precision, recall, F1 (macro/micro/weighted), per-class confusion matrix, AUROC/AUPRC |
| Calibration | Reliability diagram, Brier score, expected calibration error; probability thresholds |
| Detection/operational | Detection latency, false alarms per day/hour, missed critical events, time-to-detect, escalation correctness, cost-sensitive decisions |
| Robustness | Noise, missing sensors, out-of-range/QC flags, drift, cross-site/cross-scenario/external-test, domain shift |
| Statistical | Bootstrap CIs, multiple seeds/repeats, McNemar/pairwise tests, effect sizes; report sample sizes and exclusions |
| Edge/compute | ONNX/edge latency p50/p95, memory, model size, throughput, fallback behavior |
| Reporting | Tables/figures with uncertainty, data/model cards, limitations, reproducibility checklist, and a clear "real vs synthetic" label |

## 7. Integration into `ml_engine`

- Data versioned under `data/real/` and referenced by the training/eval scripts; no overwrite of the existing synthetic dataset.
- Retrain only the affected model(s), export ONNX with the existing preprocessing/calibration, and run the promotion gate + full evaluation.
- Update `model_metrics.json`, README/data cards, and tests; run platform/mesh/ML/E2E suites and the build/type-check.
- Feature-flag the new model; keep the previous model as rollback. Do not switch the live bridge time-series model to synthetic-labeled-as-real.
- Deploy the new build to Render only after the gate; verify new endpoints/health; the current live instance is still the older build (`/api/admin/status`, `/api/mesh/status` 404).

## 8. Phases, gates, checkpoints

| Phase | Work | Gate / checkpoint |
|---|---|---|
| R1 Source/screen/license | Fetch/screen Kaggle candidates; record license/provenance | **Done (draft):** only Passive admitted; Antwerp/SDNET conditional; IoT excluded; synthetic excluded |
| R2 Ingest/QC/provenance | Freeze raw, hashes, data cards, QC/duplicate/leakage reports, label mapping | All acceptance criteria met; QC report signed off; no synthetic-as-real |
| R3 Network model/train/evaluate | Passive train/external test; baselines; metrics/calibration; mesh integration | External-test gate passed; metrics reported with CIs; latency/edge check |
| R4 Defect image model (conditional) | SDNET if license clarified; grouped splits; CNN vs baseline; metrics/calibration | License confirmed; split/leakage clean; metrics/CIs reported |
| R5 Bridge vibration (conditional/exception) | Z24/KW51 or site-specific data; mapping/expert review; train/evaluate; cross-site | License/access/provenance; expert label review; external-site gate; no synthetic-as-real |
| R6 Integration/deploy | Data/model versioning, retrain/export, gate, tests, deploy, verify | Gate + suites green; new build verified live; rollback/flags documented |

Each phase ends with a Phase Checkpoint Report: what is done, what is not, key takeaways, and the functional delta. No phase starts if its gate fails.

## 9. Deliverables / evidence

- Screening report (done, draft).
- Data cards + SHA-256/provenance manifest for every admitted dataset.
- QC/leakage/duplicate report and label-mapping document.
- Training/evaluation report with the full matrix above, per-class/confusion tables, external-test results, CIs, and latency.
- Model cards, ONNX artifacts, preprocessing/calibration files, and reproducible run commands.
- Test logs (ML, E2E, platform, mesh), build/type-check, and deployment verification.
- A clear "real vs synthetic" statement for every model and every claim.

## 10. Risks / mitigations

- **License gaps (Antwerp/SDNET):** do not use until confirmed; request author/original-source license or exclude.
- **Paper under review:** disclose; do not claim peer-reviewed validation.
- **Image vs time-series:** SDNET supports defect images, not the six-class vibration engine; keep models separate.
- **No Kaggle bridge vibration data:** use Z24/KW51 exception or site-specific data; otherwise keep synthetic and label it.
- **Limited network data (6 devices / one gateway):** report coverage limits; do not generalize to all node networks.
- **Class imbalance / small defects:** class weights/resampling only with validation, per-class metrics, and CIs.
- **Compute/zero budget:** local CPU, small models, caching, no paid services; document constraints.
- **Overfitting/leakage:** time-based and grouped splits; external test; no random window/image leakage.
- **Privacy/security:** Passive data has no payload/DevAddr; still avoid secrets/PII in reports; secure data paths.
- **Deployment lag:** live Render still older build; deploy only after gate and verify.

## 11. Approval decisions required

1. **Scope:** strict Kaggle-only (admit Passive LoRaWAN; keep bridge vibration synthetic; SDNET/Antwerp only if license clarified), **or** allow non-Kaggle Z24/KW51 for real bridge vibration, **or** provide site-specific data.
2. **Conditional datasets:** exclude Antwerp/SDNET until licenses are confirmed, or pursue clarification and include only if confirmed.
3. **Next step:** approve ingestion/training of the admitted Passive LoRaWAN network model with an external-test gate, or deliver plan/screening only.

No ingestion, training, or injection into `ml_engine` will proceed until approval is recorded.
