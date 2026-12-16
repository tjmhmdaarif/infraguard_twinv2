# Pending Work — Audit and Phase Plan

## Baseline audit (2026-12-16)

- Two code locations exist: app repository `C:/Users/muham/infraguard_workspace/infraguard_twinv2` (git branch `main`, local commit `197fb1d` not pushed; baseline commit `afce1bf`) and separate ML workspace `C:/Users/muham/infraguard_ml` (not a git repository; outputs must not be blindly committed or copied wholesale).
- App server entrypoint is root `server.ts`; mesh routes already exist there and are auth-protected. Live Render previously returned 404 for `/api/mesh/status` and `/api/admin/status`, so the deployed app was behind the local source at the time of the last check.
- The ML directory has exported models/metrics and a small opt-in app contract: Python inference service + authenticated Node proxy. Keep the boundary separate; do not alter the existing six-class classifier or its schemas.
- Current real-data model evidence: Passive LoRaWAN macro F1 0.996276 on later-period n=48,176; Antwerp mean/median/P95 error 392.43/210.38/1373.49 m on time holdout; SDNET 44-feature LightGBM macro F1 0.620566, cracked recall 0.333 on grouped n=500; Z24 macro F1 0.368093 on held-out setups, gate fail.
- SDNET CNN training is complete (4 epochs, fit 6,000, validation 4,590, test 11,016 grouped images). `sdnet_crack_cnn.pt` and `sdnet_crack_cnn.onnx` are separate from the active 44-feature baseline; the earlier bad export/metrics were isolated, baseline ONNX restored, and `verify_sdnet_cnn.py` now verifies logits/probabilities (max abs diff 1.04e-7 / 5.96e-8). CNN macro F1 0.5556 is below the baseline macro F1 0.6206, so it is not promoted.
- The Node app now has an admin-only proxy for `/api/auxiliary-ml/{network|antwerp|sdnet}` and admin status, guarded by DB flag `real_data_aux_models` (default false), with shape/batch/timeouts and fail-closed responses. The Python HTTP bridge binds loopback by default and requires a bearer token for external binds; the Node proxy requires a token for non-local URLs.
- Local tests pass so far: Node platform suite 8/8; TypeScript check clean; Python inference/HTTP tests 6/6; real ONNX inference smoke for the three production-baseline models succeeded.
- The Node proxy and Python service are not deployed/configured to a remote private endpoint; feature flag remains off. Do not deploy/enable without private-network endpoint + token and live test.

## Phase contract

### P1 — Finish export/evidence
- **Complete.** Corrected CNN checkpoint/ONNX saved separately from the active baseline; ONNX/PyTorch parity and test metrics were independently verified, and the weaker CNN remains research-only.
- Acceptance met: checkpoint/ONNX exist; ONNX loads; output shapes and numerical parity verified; metrics are saved and explicitly compared with the feature baseline.

### P2 — Improve/verify baselines
- Improve Antwerp localization with validation-selected features/neighbor baselines; current error remains coarse.
- SDNET: evaluate the CNN carefully; currently it underperforms feature baseline macro F1 (0.5556 vs 0.6206) and is research-only.
- Z24 remains research-only until a group holdout improves; no mapping of its 17 labels into the six InfraGuard classes without source-author evidence/engineering approval.
- Acceptance: per-class/asset metrics, output schema, ONNX parity; report passes or fails without threshold tuning on test.

### P3 — Add gated local ML-engine integration
- Implement additive, optional inference APIs/modules for network, coarse localization, and crack-image benchmark only. Keep the current six-class production path unchanged. Flags default OFF; deterministic fallback is “unavailable / no auxiliary inference,” not guessed data.
- Acceptance: tests for flags on/off, malformed input, missing model, input range/shape, and outputs; typecheck/build and relevant suites pass. No live deployment until later approved rollout.
- **Status: local implementation complete; Node proxy uses admin auth and DB flag `real_data_aux_models=false` by default. Python service binds loopback unless an auth token is configured. Node proxy and model service have not been deployed or connected to live user telemetry.**

### P4 — Deployment and live proof
- Before deployment, provide a private HTTPS inference URL and matching `AUXILIARY_ML_TOKEN`, then add/configure the Python model service on a private network. Keep the feature flag off until both services pass live inference smokes.
- **Blocked on two concrete preconditions:** (1) Render dashboard confirms the live service is on the **Free** plan with **no persistent disk** (`srv-dcbu2tcipgvc738a8s00`, project `intialmvp`), and Render disks require Starter; a deploy would reset SQLite (414 rows, spin-down observed). (2) No private HTTPS inference URL/token exists for the Python model service. A local Node → Python → ONNX smoke passes (HTTP 200, invalid shape 400), and the app build is committed locally as `197fb1d` but not pushed; live `/api/admin/auxiliary-ml/status` is still 404 (old build, last successful deploy `ad38537`).
- After both preconditions are met and live smokes pass: push, deploy, verify the new build with the new-code-only route, confirm health/routes and flag-off fallback, and keep a rollback path. No external deployment made.
- Acceptance: live response proves new build, actual ONNX output on admitted model, and default/off fallback. A 404/old response means not deployed.


## Non-completable without new evidence/authorization

- IoT training: needs explicit rights/license from author. Do not download/use merely because the user generally approved completing tasks; platform license is still unknown.
- Site-specific model validation: needs actual user/hardware readings plus site/sensor metadata and expert labels.
- Six-class real retraining: requires a defensible mapping from real measured samples to those six classes; none of the admitted datasets provides it.
- Physical device/field validation and IEEE publication submission: cannot be done without hardware/access and human author review; can prepare an evidence-backed report, not claim the field trial/publication occurred.

## Compatibility constraints

Preserve the existing six-class telemetry inputs/outputs, route auth, existing mesh behavior, feature flag semantics, and current live deployment until P3 is locally green. New model surfaces are supplementary only and feature flags must be off by default.
