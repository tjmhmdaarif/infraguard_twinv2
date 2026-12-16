# InfraGuard — Real-Data Phase Checkpoint

**Phase:** R1–R3 (source/screen, ingest/QC, network train/evaluate) + Z24 real-data trial (R5 pilot)
**Date:** 2026-12-15
**Status:** Partial success — network model PASS; Antwerp coarse baseline trained; SDNET weak baseline trained; Z24 real-data gate FAIL; six-class engine remains synthetic.

## What's Done

- Fetched/screened four Kaggle candidates plus the non-Kaggle Z24 bridge benchmark under the approved mix of options 1–3.
- Admitted **Passive LoRaWAN Traffic v2** (CC BY 4.0; real decoded frames; 30-day analysis + 25-day external test; reproducible analysis script; paper under review disclosed).
- Froze the Passive data under `data/real/passive_lorawan/` with SHA-256 manifest and QC: 54,893 + 48,176 rows, 18 columns, CRC valid, 0 duplicate keys, QC flags documented.
- Trained and exported a 3-class message-class LightGBM model (`network_message_class.onnx`, 19 features).
  - External test n=48,176: accuracy **99.47%**, macro F1 **99.63%**, weighted F1 99.47%, macro OVR AUC 0.99885, Brier 0.00304, ECE 0.00263, bootstrap 95% CI [0.99586, 0.99676], latency p50 2.86 / p95 3.27 ms, ONNX-vs-sklearn max prob diff 1.33e-7.
  - Random Forest: 99.30% / 99.46%; majority: 59.77% / 24.94%.
- Trained/exported a Z24 17-scenario model (`z24_scenario_classifier.onnx`, 513 features) using a **grouped setup holdout** (setups 6–8 test, 0–5 train; 1,020/510 rows; 60/30 per class) and 5-fold grouped CV.
  - CV macro F1 **61.74% ± 7.98%**; test accuracy **45.49%**, macro F1 **36.81%**, macro OVR AUC 0.8117, macro AP 0.4997, Brier 0.0508, ECE 0.3580, bootstrap [0.3404, 0.3907], latency 3.35/3.82 ms, ONNX diff 3.49e-7.
  - 232/510 correct; six scenarios (8, 11, 12, 13, 15, 16) never predicted; Random Forest 47.45% / 41.45%.
- Documented the six-class engine remains **CALIBRATED_SYNTHETIC** (pure n=14,487: 97.53% accuracy, 97.39% macro F1; all n=14,999: 97.09%/96.83%), not real-world validation.
- Admitted **Antwerp 2019** after the original Zenodo record (3904158, CC BY 4.0) confirmed the license; downloaded the original CSV (130,429 rows, MD5 `9c336dd917074c19b2868dfd71f3774b`), trained 89-feature LightGBM/RF fingerprint localization (time-based 70/10/20; external test n=26,086): LightGBM horizontal mean **392.43 m** / median **210.38 m** / P95 1373.49 m, 34.12% within 50 m, 39.92% within 100 m; ONNX diff 2.09e-5 / 3.09e-6; latency 0.279/8.906 ms.
- Admitted **SDNET 2018** after the USU/GitHub sources confirmed **CC BY 4.0**; used the 56,092-image Kaggle copy (230 source groups; 8,484 cracked), trained a 44-feature LightGBM baseline on a grouped 2,000/500 subset (1,810/190 fit/val): test accuracy **0.8140**, macro F1 **0.6206**, AUROC **0.6775**, cracked recall **0.333**, confusion `[[382,43],[50,25]]`; ONNX diff 1.73e-7. This is the current integrated model: a weak first baseline, not a CNN.
- A separate 4-epoch CNN was trained on 6,000 fit / 4,590 validation / 11,016 test grouped images (best validation macro F1 0.6017). Test accuracy 0.6441, macro F1 0.5556, AUROC 0.7135, Brier 0.2209, ECE 0.0576, confusion `[[6005,3360],[561,1090]]`. Its separate ONNX export matches PyTorch logits/probabilities within 1.04e-7 / 5.96e-8. It is not promoted because macro F1 is below the feature baseline (0.6206).
- `verify_real_models.py` now checks all four ONNX models (network, Z24, Antwerp, SDNET) and prints `VERIFY_OK`.
- Produced `reports/REAL_DATA_PHASE_REPORT.md`, `reports/network_model_metrics.json`, `reports/z24_model_metrics.json`, `reports/antwerp_model_metrics.json`, `reports/sdnet_model_metrics.json`, and `KAGGLE_DATA_SCREENING.md`.

## What's Not Done / Blocked

- **Z24 gate FAILED**: macro F1 0.3681, 6/17 classes never predicted, test 45.49%. Do not deploy. The model is research-only until features/CNN/grouped CV improve.
- **No real Kaggle bridge vibration/strain data with the six InfraGuard labels.** The six-class engine cannot be honestly upgraded from Kaggle-only data.
- **IoT excluded**: license Unknown; Antwerp remains coarse localization; SDNET feature baseline is weak and CNN underperforms; digital-twin bridge data is explicitly synthetic.
- **KW51 and site-specific data not fetched/provided.** No credible dataset labels were found that map directly to all six InfraGuard classes; no real six-class model promotion is justified.
- Optional Python inference + loopback HTTP service and admin-only Node proxy are implemented for Passive LoRaWAN, Antwerp, and SDNET; both are opt-in and the DB flag defaults OFF. Z24 is omitted because it failed its gate. The existing six-class path is unchanged.
- Verification: Python inference/HTTP tests 6/6, app platform 8/8, mesh 6/6, TypeScript clean, Vite production build passed (existing chunk-size warning); real ONNX verifier prints `VERIFY_OK`. CNN ONNX compared to PyTorch: max abs diff 1.04e-7 logits / 5.96e-8 probabilities.
- Local Node → Python → actual network ONNX inference smoke passed through the admin-gated proxy using a temporary DB; the flag was reset to OFF afterward. Invalid Python API feature width returned 400.
- No remote model endpoint is configured and nothing has been deployed or connected to live telemetry. Need a private HTTPS inference endpoint and matching token before enabling/deploying.
- Local commit `197fb1d` contains the integration/docs; it is **not pushed**. Live check on 2026-12-16: `/api/health` returned ok after a spin-down (uptime 5s, 414 rows) but `persistent_disk_configured: false`; the new `/api/admin/auxiliary-ml/status` route returned 404, confirming the live service is still the old build.
- Render dashboard inspected (service `infraguard_twin`, ID `srv-dcbu2tcipgvc738a8s00`, project `intialmvp`): plan is **Free**, **no persistent disk**, auto-deploy is on, and the last successful deploy is `ad38537` (live URL `https://infraguard-twin.onrender.com`). Render disks require a paid Starter plan, so the free service cannot be made durable without an upgrade or an external datastore. Pushing `197fb1d` would trigger auto-deploy and reset SQLite, so it remains unpushed.

## Key Takeaways / Functional Delta

- The Passive network model is a strong, externally validated network-characterization model on a real 25-day holdout, with calibrated probabilities and a reproducible ONNX artifact. It can feed mesh/traffic/link-quality experiments behind a flag.
- Antwerp is a **coarse** fingerprint-localization baseline (hundreds of meters), not high-precision positioning; SDNET is a **weak** engineered-feature baseline (cracked recall 0.333), not a deployable defect model. Both are real-data first passes, not final models.
- The third-party GitHub SDNET package is a data/metadata package, not a pretrained model; we trained our own baseline. A specific third-party model would need its own license/permission before use.
- The Z24 trial proves real bridge vibration data are available (MIT) but the current 513-feature LightGBM does **not** generalize across held-out setups; six classes are never predicted. This is a useful negative result and a concrete modeling task, not a deployable achievement.
- The synthetic six-class engine remains strong on its own distribution but has not been validated on real bridge scenarios. Real-world claims require the Z24/KW51/site-specific work plus expert/physics label mapping and a new gate.

## Next Steps

1. Improve Antwerp: richer RSSI/coverage features, KNN/CSI or ensemble baselines, full data, spatial/time splits; keep it labeled coarse until it beats the current mean/median trade-off.
2. Train an SDNET CNN on GPU/transfer learning (full or larger subset), resolve the 56,091 vs 56,092 patch count, and use the 44-feature baseline only as a benchmark.
3. Improve Z24: 1D CNN or richer spectral/wavelet features; grouped CV/hyperparameter search; clarify scenario mapping before any six-class use.
4. Obtain the author's license/permission for IoT; otherwise keep it excluded.
5. Fetch/evaluate KW51 and any site-specific data.
6. Integrate network/Antwerp/SDNET ONNX into the mesh simulator/analytics behind flags, with inference tests; retrain the six-class engine only with real, expert/physics-mapped labels and a new time/site-grouped gate; deploy only after gates, verify live endpoints/health, keep rollback/flags.

## Reproduction

```bash
cd ~/infraguard_ml
.venv/Scripts/python.exe ingest_passive_lorawan.py
.venv/Scripts/python.exe train_network_model.py
.venv/Scripts/python.exe train_z24_scenarios.py
.venv/Scripts/python.exe train_antwerp_localization.py
.venv/Scripts/python.exe train_sdnet_features.py
.venv/Scripts/python.exe verify_real_models.py
```
