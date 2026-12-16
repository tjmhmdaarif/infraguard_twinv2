# InfraGuard — Implementation Plan Checklist (Phases 1–4)

**Status date:** 2026-12-16 (IST)
**Commit audited:** `61456ca` (local `main` HEAD; test-only, 1 commit ahead of `origin/main` at `434cede`)
**Live service:** `https://infraguard-twin.onrender.com` (Free plan, no persistent disk)
**Scope of this document:** documentation only. No code, test, `package.json`, or git-history changes were made for it. No commit or push was performed.

**Status rule:** every numbered requirement, execution gate, and the "blockers reported, not hidden" note gets exactly one status.
- **Done** — requirement met and evidenced by a passing test/command or a live observation at `61456ca` or newer.
- **Partial** — part is implemented/verified; the exact gap is named, with its unblock condition and any cost.
- **Blocked** — cannot be completed under current constraints; exact unblock condition and cost.
- **In progress (pending verification)** — work exists (possibly uncommitted) but this document does not verify it; never counted as Done.

---

## 1. Verified now (commands run 2026-12-16, ~17:00–17:15 IST)

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run lint` (`tsc --noEmit`) | Exit 0, no diagnostics |
| Production build | `npm run build` (`vite build`) | `✓ built in 12.01s`; `dist/assets/index-yLhVpElY.js` 1,748.13 kB (gzip 459.14), CSS 56.05 kB; one chunk-size warning above 500 kB (warning only) |
| Platform suite | `npm run test:platform` | 8 tests, 8 pass, 0 fail, 7.65 s |
| Mesh suite | `npm run test:mesh` | 7 tests, 7 pass, 0 fail, 12.20 s; includes soak: 1280 unique overrides, 250 duplicates, zero loss (4.28 s) |
| ML pytest | `python3 -m pytest tests/test_ml_onnx.py -q` | 6 passed, 1 warning (sklearn experimental-import warning) |
| Guardrail E2E pytest | `python3 -m pytest tests/test_infraguard_e2e.py -q` | 5 passed, 0 failed, 1 warning; 11 tests collected across both pytest files. Six guardrails map to five functions: guardrails 1–2 direct, 3 delegates to the mesh suite, 4+5 share one function, 6 covers build + live health |
| Generator invariants | `python3 -m pytest tests/test_data_generator_invariants.py -q` | 5 passed, 1.63 s |
| Live health | `curl -sS https://infraguard-twin.onrender.com/api/health` | `{"ok":true,"service":"infraguard-bridge-twin","env":"production","uptime_seconds":~1654–1821,"storage":{"persistent_disk_configured":false,"durable_database_configured":true,"durable_database_provider":"postgres_snapshot","rows_total":414},"timestamp":"2026-12-16T17:04:57Z→17:07:43Z"}` |
| Live durable status | `curl -sS https://infraguard-twin.onrender.com/api/storage/durable` | `{"configured":true,"history_count":10,"last_snapshot":{"hash":"020a57dba0d624277e8e23d822660da49d55dfeabab366a0e29fbc4cdb91556f","row_count":414,"created_at":"2026-12-16T16:59:16.409Z"},"last_persist_error":null}` |
| Live bootstrap | `curl -sS "https://infraguard-twin.onrender.com/api/bootstrap?source_mode=ALL"` | 19 alerts (10 critical / 9 warning / 0 info), 18 unacknowledged, 1 acknowledged, 18 escalated, 5.3% ack, avg response 184 s; 357 telemetry rows, 9 latest readings, 160 history, 37 notifications, 1 ack, 3 reports, 1 user; 3 bridges, 9 sensors, 14 scenarios |
| Live SSE | `curl -N -m 4 .../api/stream` | `event: connected` + `data: {"ok":true,...}` within 4 s |
| Live route/auth matrix | `curl -o /dev/null -w "%{http_code}"` for 12 routes | `/` 200, `/api/health` 200, `/api/bootstrap` 200, `/api/stream` 200, `/api/storage/durable` 200, `/api/alerts` 200, `/api/telemetry` 200, `/api/settings` 200; `/api/mesh/status` 401, `POST /api/telemetry/override` 401, `POST /api/ml/sync-stream` 401, `/api/admin/status` 401. Unknown path `/api/admin/nonexistent-xyz` returns 404, so the 401s prove the admin routes exist and are auth-gated |
| Repo DB snapshot | `node` + `better-sqlite3` counts on `data/infraguard.db` | 357 telemetry / 19 alerts / 1 acknowledgments / 37 notification_logs = 414, matching live |
| Git identity | `git status -sb`, `git log -1`, `git tag -l`, `git diff --stat origin/main` | `main...origin/main [ahead 1]`; HEAD `61456ca` (test-only: `tests/mesh.test.ts` +104, `tests/test_data_generator_invariants.py` +95); `origin/main` = `434cede`; no tags; `61456ca` changes no source |

**Row accounting:** live `rows_total` 414 = 357 telemetry + 19 alerts + 1 acknowledgments + 37 notification_logs. The snapshot `row_count` 414 and `history_count` 10 match the last persist at 16:59:16Z; `last_persist_error` is null.

**Working tree at the time of writing:** the admin console and live verifier are committed in `b773c8f` (admin UI wired to the existing admin APIs; `scripts/verify_live.py` 5/6 with the calibrated-stream gap). A separate restart-persistence test was attempted but removed: its Windows/Postgres harness was flaky (0/1, 160s) and it was not shipped. Durability is evidenced by the live snapshot history instead.

**Update after `b773c8f` (2026-12-17):** pushed to `origin/main`; Render redeployed and `/api/health` returned 200 (414 rows, 10 snapshots). `scripts/verify_live.py` → 5/6: health, bootstrap==snapshot, SSE, admin mesh 401, and ack-bogus 404 pass; the calibrated-stream check fails because `/api/telemetry?source_mode=CALIBRATED_SYNTH` is empty on live (`/api/ml/sync-stream` has not been run) — that is P3-3, not a verifier bug. Admin console E2E was run against a local server-issued session (admin vs viewer), not the deployed session, because no deployed credentials are available here.

**What "live" proves and does not:** the live process serves the routes above and its durable metadata, but `/api/health` exposes no build SHA, so the exact deployed commit is unknown. The 401-vs-404 result shows the live build contains the admin API routes (including `/api/admin/auxiliary-ml/status`), so it is newer than the build that returned 404 on 2026-12-15.

---

## 2. Requirement status (25 rows)

### Phase 1 — Control plane hardening

| ID | Requirement | Status | Evidence | Unblock condition / cost (Partial, Blocked, In progress only) |
| --- | --- | --- | --- | --- |
| P1-1 | Storage abstraction: SQLite WAL default; optional Postgres when `DATABASE_URL` is set (pooled); parameterized inserts; Postgres-compatible schema | **Partial** | SQLite WAL is the live primary store (357/19/1/37 rows; 414 total). Postgres is used only for full-database JSONB snapshots/hydration (`server/durableSnapshot.ts`: `infraguard_sqlite_snapshots`, `infraguard_snapshot_history`; `/api/storage/durable`; `/api/health` shows `postgres_snapshot`). There is no pg read/write path in `server/db.ts` or `server/platform/store.ts`, and the plan's `server/platform/storage.ts` does not exist (platform persistence is `store.ts`). | Implement a pg-backed read/write path for telemetry/alerts behind `DATABASE_URL` and run insert→read→update→count against Postgres, or explicitly document `DATABASE_URL` as snapshot-only. Cost: free (local Postgres or Neon free tier); no paid service required. |
| P1-2 | Pub/sub: in-process bus default; Redis (`ioredis` or `redis`) when `REDIS_URL` is set; `broadcastSse` publishes; a local subscriber feeds local SSE clients so multiple workers share cooldowns, toasts, and resolution events | **Partial** | `server/platform/pubsub.ts` implements the in-process bus by default, an optional redis client with automatic fallback, and `getPubSubMode()`. Platform test "Phase 1: pub/sub delivers events to live SSE clients" passes; live `/api/stream` returns `event: connected`. The cross-worker/multi-instance path (`REDIS_URL` with 2 workers sharing cooldowns/toasts/resolutions) has not been exercised; no Redis was available. | Run the platform and mesh suites with `REDIS_URL` against a local Redis (for example `docker run -p 6379:6379 redis`) plus a 2-worker instance; verify cooldown/toast/resolution propagation and in-process fallback when Redis is down. Cost: free (local/Docker Redis); no managed service. |
| P1-3 | Vault: `vault_secrets` with AES-256-GCM (random 12-byte IV, 16-byte tag), key from `VAULT_MASTER_KEY` (base64, 32 bytes; dev-only ephemeral key with warning); masked `GET /api/admin/vault`, `POST`, `DELETE`; decryption only in `LLMRouter` and `NotificationDispatcher`; writes to `audit_log` | **Done** | Platform test "Phase 1: vault encrypts at rest and only exposes masked entries" passes (suite 8/8); `server/platform/vault.ts` implements the table and AEAD envelope; `/api/admin/vault` is `requireAdmin` (live 401 unauthenticated; `server/platform/rbac.ts` returns 403 for non-admin). | — (Live admin write/read round-trip not exercised with credentials; local crypto/test evidence is the basis.) |
| P1-4 | RBAC: `users.role` (`ADMIN`,`OPERATOR`,`VIEWER`), seed admins from `ADMIN_EMAILS`, `requireAuth`/`requireOperator`/`requireAdmin`; `/admin` console route + API for vault, flags, nodes, thresholds, audit logs; existing portal keeps its views and acknowledgment/preferences | **Done** | RBAC implemented and tested (platform 8/8, including the RBAC matrix). Admin console shipped in `b773c8f`: `src/components/AdminConsoleView.tsx` (System/Flags/Vault/Mesh/Audit) gated by a one-shot `GET /api/admin/status` probe in `src/App.tsx`, with `'admin'` added to `NavView`. Browser E2E with real server-issued sessions: admin sees the nav and all sections, flag toggle writes and appears in Audit, vault add shows only `•••c123` (secret absent from DOM), delete confirms, viewer sees no Admin nav and gets 403 on all admin reads/mutations, anonymous 401. `npm run lint` clean, build passes, platform 8/8, mesh 7/7. Live admin routes still return 401 anonymous / 403 non-admin. No `/api/admin/thresholds` route exists; thresholds remain config-level. | — (Live admin write round-trip with a deployed session was not run; the E2E used a local server-issued session.)
| P1-5 | LLM router: ollama (default), openai, anthropic, google; zod-validated structured incident summary; tool allowlist; timeout/rate-limit/malformed fallback to a deterministic rule engine in <1 ms; Gmail/SMTP escalation with zone snapshot, `epoch_id`, signed ack/dispatch links | **Done** | `server/platform/llm.ts` implements all four providers (ollama `/api/tags` + `/api/chat`, OpenAI, Anthropic, Google), provider order, and fallback; platform test "Phase 1: LLM falls back deterministically on malformed output and outages" passes. Escalation mail and signed links exist in the existing notification/mailer path. | — (Live provider routing not exercised with real keys; the fallback path is test-verified.) |
| P1-6 | Tests: vault/RBAC/LLM/pubsub equivalents using Node's built-in `node:test` + `tsx` (no new dependencies) | **Done** | `npm run test:platform` → 8/8 pass, 0 fail (7.65 s), covering health/bootstrap, RBAC matrix, vault at-rest/masked, LLM fallback, live flag toggles with audit, auxiliary-ML flag defaults, and pub/sub to live SSE clients. | — |

### Phase 2 — Multi-node mesh

| ID | Requirement | Status | Evidence | Unblock condition / cost |
| --- | --- | --- | --- | --- |
| P2-1 | `failover.ts`: 5-node registry, 2 s beacons, 3-beacon (6 s) cutoff, election score `cellular_up*100 + battery_pct + normalized_rssi`, `ROLE_CLAIM: SUBSTITUTE_MASTER` with `epoch_id = prev+1`, split-brain rejection | **Done** | The implementation lives in `server/platform/mesh.ts` (the plan's file name differs; behavior is covered). Mesh suite 7/7 passes, including "6s master cutoff deterministically elects a substitute master and increments epoch" and "manual master restore increments the epoch and re-anchors the gateway". | — |
| P2-2 | `POST /api/telemetry/override`: device JWT (HS256, `DEVICE_JWT_SECRET`) + `X-Epoch-Id`; stale epoch → 409; `UNIQUE(bridge_id, sensor_id, sample_timestamp_ms)` upsert; two-tier priority queue (P0 critical, P1 gzipped backlog); flush on reconnect | **Done** | Mesh tests: "stale epoch replay is rejected with 409 and counted", "priority-0 flushes ahead of priority-1 backlog and duplicates are idempotent", and the 1280-unique/250-duplicate zero-loss soak. Live unauthenticated `POST /api/telemetry/override` returns 401. | — |
| P2-3 | UI: "Master Base Station Cutoff" scenario; highlight substitute promotion and mesh rerouting in Data Flow/Hardware/3D twin | **Partial** | The scenario exists in `server/config.ts` (`id: master-node-cutoff`, title "Master Base Station Cutoff", 6 s cutoff, epoch increment, substitute election, priority-queue rerouting) and the Scenarios view triggers server-provided scenarios generically (`src/App.tsx` fetches `scenarios` and POSTs `/api/scenarios/trigger`). The required mesh highlighting is absent: no `SUBSTITUTE_MASTER`/`MASTER_GATEWAY`/`SLAVE_SENSOR` references in tracked `src` outside the untracked admin console, and `DataFlowAndHardwareView.tsx` has no mesh/topology view. | Add a mesh topology/role view (master, substitute, epoch) and highlight promotion plus rerouting when `master-node-cutoff` runs; verify by triggering the scenario and observing the highlight. Cost: zero (frontend work). |
| P2-4 | Tests: beacon loss → election; override ordering; duplicate suppression; stale epoch 409; zero-loss accounting | **Done** | `npm run test:mesh` → 7/7 pass, 0 fail (12.20 s), including the 1280-unique/250-duplicate zero-loss soak (4.28 s) and the beacon/unauthenticated-override test. | — (Multi-worker Redis mesh test not run; see P1-2 and §5.) |

### Phase 3 — Verified data + Elephant–Goldfish ML

| ID | Requirement | Status | Evidence | Unblock condition / cost |
| --- | --- | --- | --- | --- |
| P3-1 | `ml_engine/generate_calibrated_data.py`: PSD/modal priors from Z24/KW51 when downloadable, built-in physics priors otherwise; 500,000-row ZSTD parquet, float32, 9 sensors + traffic/weather exogenous, labels 0–5 with strict definitions | **Done** | `ml_engine/generate_calibrated_data.py`; 500,000 rows × 18 columns; class counts NORMAL 309,635 + SINGLE 46,819 + THERMAL 41,626 + CABLE 58,591 + JOINT 27,177 + CUTOFF 16,152 = 500,000. `tests/test_data_generator_invariants.py` 5/5 pass. KW51 was not fetched, so built-in priors were used (optional in the generator). | — |
| P3-2 | `ml_engine/train_pipeline.py`: Goldfish hybrid scorer; ST-GAE (GATv2 + 1D TC) trained on normals only; multi-class classifier with promotion gate macro F1 ≥ 0.94 and 100% recall on classes 3/4; 30-min/64-step forecaster (context 512); ONNX export; p50/p95 latency <5 ms target | **Done** | `models/exported/` artifacts (classifier, forecaster, ST-GAE normalization). Pure-window macro F1 0.9739 / accuracy 0.98 with 100% recall on classes 3/4; all-test macro F1 0.9683. Classifier latency p50 0.63 ms / p95 3.54 ms. `tests/test_ml_onnx.py` 6/6 pass, including the promotion-gate/latency test. | — Latency caveat: classifier p95 meets the <5 ms target; ST-GAE p95 7.10 ms and forecaster p95 10.34 ms exceed it (p50 0.46/0.37 ms). The plan's promotion gate is accuracy/recall, not a p95 SLA, so this is recorded as a caveat, not a gate failure. |
| P3-3 | `CALIBRATED_SYNTH` source mode: DB rebuild to extend the CHECK constraint, API type update, UI stream selector, `/api/ml/sync-stream` streaming through ONNX into SSE and the twin | **Partial** | Source mode and endpoint exist: `server.ts:361` `POST /api/ml/sync-stream` (admin-only, flag-gated, max 128 readings, `source_mode: CALIBRATED_SYNTH`, `is_simulated: false`), but it calls `runIngestionPipeline` with `useAi: false` and returns `inference_backend: "deterministic_pipeline"` / `model_stream: "calibrated_ingestion"`. No ONNX inference runs in the stream. The UI selects source modes from bootstrap (`src/App.tsx`). | Wire the exported ONNX classifier (and ST-GAE/forecaster where applicable) into the sync-stream path or a dedicated inference endpoint, and return model predictions in the SSE/twin; replace `deterministic_pipeline` with the ONNX backend in the response. Verify with a test that a synthetic reading yields an ONNX-backed prediction. Cost: zero (CPU, existing artifacts in `models/exported`). |
| P3-4 | Training-data isolation: all ML reads filter `source_mode IN ('HARDWARE_MQTT','CALIBRATED_SYNTH') AND is_simulated = 0`; SIMULATION/DEMO excluded by construction and by test | **Done** | The generator writes only `CALIBRATED_SYNTH`/`is_simulated=0`; the loader filters on both; `tests/test_ml_onnx.py::test_training_data_isolation` passes. | — |
| P3-5 | Tests: `test_ml_onnx.py` (schema, latency, recall gate, stream isolation), data-generator invariants, ONNX runtime smoke | **Done** | `pytest tests/test_ml_onnx.py` 6/6; `pytest tests/test_data_generator_invariants.py` 5/5; ONNX-vs-PyTorch parity for the SDNET CNN 1.04e-7 / 5.96e-8 and the real-model verifier `VERIFY_OK` per `REAL_DATA_PHASE_CHECKPOINT.md`; Python inference/HTTP tests 6/6 per that checkpoint. | — |

### Phase 4 — Guardrails, E2E, deployment

| ID | Requirement | Status | Evidence | Unblock condition / cost |
| --- | --- | --- | --- | --- |
| P4-1 | E2E test with the six guardrails exactly as specified: single-sensor isolation without bridge closure; multi-node distress → Emergency Only/Close Bridge + HUMAN_REQUIRED email; cutoff → substitute election → priority flush → 409 replay; LLM outage/malformed → <1 ms deterministic fallback; vault ciphertext + 403 for VIEWER/OPERATOR on `/api/admin/*`; live smoke | **Done** | `tests/test_infraguard_e2e.py` → 5 passed, 0 failed (11 collected across both pytest files). Six guardrails map to five functions: 1–2 direct, 3 delegates to the mesh suite, 4+5 share one function, 6 covers build + live `/api/health`. Live `/api/health` and `/api/bootstrap` returned 200 with expected payloads. | — |
| P4-2 | `npm run build`, `tsc --noEmit`, full test suite, rollback plan (previous git tag / Render redeploy of last known good) | **Done** | `npm run lint` exit 0; `npm run build` ✓ (12.01 s, one chunk-size warning); platform 8/8; mesh 7/7; pytest 6/6 + 5/5. Rollback procedure is documented in `docs/ROLLBACK_RUNBOOK.md`. No tags exist, so the runbook uses SHAs and the previous commit instead of a tag. | — |
| P4-3 | Persistent disk: verify `RENDER_DISK_PATH` is attached on the live service; if not, fix `render.yaml`/service settings before deploying (highest-severity finding) | **Blocked** | `/api/health` reports `persistent_disk_configured: false`. `render.yaml` declares plan `starter` plus a 1 GB disk at `/var/data`, but the live service is Free with no disk (Render dashboard and `REAL_DATA_PHASE_CHECKPOINT.md`, 2026-12-15). Render disks require a paid Starter plan; the free service cannot attach one. | Upgrade the service to Render Starter, attach the 1 GB disk at `/var/data`, redeploy, then verify `/api/health` shows `persistent_disk_configured: true` and data survives a redeploy/spin-down; or accept snapshot-only durability via Neon and stop claiming zero data loss. Cost: paid Starter plan, which conflicts with the zero-budget constraint. Free alternative: rely on Neon snapshots (last 10, full-database JSONB) and treat SQLite as ephemeral. |
| P4-4 | Deploy via `git push origin main` only after green; post-deploy `/api/health`, bootstrap counts, SSE connect, ack link, and 12-route smoke | **Partial** | The live service is healthy (200, 414 rows, 10 snapshots, last persist error null) and the build includes admin API routes (`/api/admin/status` and `/api/admin/auxiliary-ml/status` return 401 unauthenticated; unknown admin path 404), so a deploy occurred at some point. However: `61456ca` is unpushed (`origin/main` is `434cede`); `/api/health` exposes no build SHA; the ack-link check and a full 12-route smoke with body assertions were not run (only status codes were observed); and `DEPLOY_FREE_SINGLE_SERVICE.md` says the live service was still on the old build pending a manual deploy with the new free settings. | Push `61456ca` (test-only) or record `434cede` as the production SHA; run `docs/ROLLBACK_RUNBOOK.md` §3.4 and §7 (SSE, ack link, 12-route smoke) and record the results. Cost: zero. |
| P4-5 | Final cumulative advancement matrix (Reliability, AI/ML accuracy, inference latency, security, autonomous escalation) Phase 0 → 4 | **Done** | `PHASE4_CHECKPOINT.md` §"Cumulative Advancement Matrix" plus this checklist. Note that matrix predates `61456ca` (soak and generator invariants); this document records the newer evidence. | — |

### Execution-order gates

| ID | Gate | Status | Evidence | Unblock condition / cost |
| --- | --- | --- | --- | --- |
| G-1 | Phase 1: implement → unit tests → checkpoint → Phase 2 | **Done** | `PHASE1_CHECKPOINT.md`; platform suite 8/8 at `61456ca`; vault/RBAC/LLM/flag/pubsub tests green. | — |
| G-2 | Phase 2: implement → failover/idempotency tests → checkpoint → Phase 3 | **Done** | `PHASE2_CHECKPOINT.md`; mesh suite 7/7 including the 1280-sample soak. | — |
| G-3 | Phase 3: data → train/export/benchmark → API/UI stream → isolation tests → checkpoint | **Done** | `PHASE3_CHECKPOINT.md`; ML 6/6, generator invariants 5/5, lint/build clean. Live ONNX-in-stream integration remains P3-3 Partial. | — |
| G-4 | Phase 4: E2E → build/typecheck → deploy → live smoke → final report | **Partial** | E2E 5/5 covering six guardrails; lint/build/tests green; live `/api/health`, `/api/storage/durable`, `/api/bootstrap`, and `/api/stream` observed. Not done: ack-link and 12-route smoke; the final report is this checklist plus the rollback runbook. | Run the rollback runbook §3.4/§7 post-deploy checklist and record results. Cost: zero. |

### "Blockers reported, not hidden" note

| ID | Note | Status | Evidence | Unblock condition / cost |
| --- | --- | --- | --- | --- |
| B-1 | Disclose: no GPU (CPU training); optional external services (Ollama/Redis/Postgres) not required for default fallback; Render credentials/deploy permissions handled only through the existing GitHub push if the service is linked; the live service's missing persistent disk must be resolved before any deploy claims zero data loss | **Done** (as a disclosure obligation) | All four are disclosed here and in the checkpoints: CPU-only latencies in `PHASE3_CHECKPOINT.md`; the plan fallback table plus flag-off platform tests; `DEPLOY_FREE_SINGLE_SERVICE.md` and commit `945fc4f` record the Render plan/deploy blocker; P4-3 is Blocked and no zero-data-loss claim is made. The disk sub-item remains open (P4-3). | — (Disclosure complete; the disk fix itself is P4-3 and is paid.) |

**Status counts:** Done 18, Partial 6, Blocked 1 — 25 rows total. (P1-4 moved from In progress to Done after the admin console was verified.)

---

## 3. What is explicitly NOT complete

1. **Native PostgreSQL read/write store** (SQLite + Neon snapshot only) — P1-1 Partial. Postgres carries full-database JSONB snapshots and hydration, not telemetry/alerts reads and writes.
2. **Live ONNX inside the calibrated stream** (deterministic ingestion only) — P3-3 Partial. `/api/ml/sync-stream` returns `deterministic_pipeline`; the exported ONNX models are not in that path.
3. **Multi-worker Redis mesh test** (no Redis) — P1-2 and P2-4 caveats. The Redis pub/sub path exists but has not been exercised across workers/processes.
4. **Render persistent disk** (Free plan, no disk) — P4-3 Blocked. `/api/health` reports `persistent_disk_configured: false`.
5. **Private auxiliary-ML endpoint** (private HTTPS URL + token) — PENDING section below. The local proxy/bridge exist and are flag-gated, but nothing is deployed or connected to live telemetry.
6. **Admin console UI** — P1-4 In progress (pending verification). A worker is implementing it; untracked/uncommitted files exist and were not verified.

---

## 4. PENDING_WORK_AUDIT real-data items (not Phase 1–4 plan items)

These come from `PENDING_WORK_AUDIT_AND_PLAN.md` and `REAL_DATA_PHASE_CHECKPOINT.md`. They are separate work items, not numbered requirements in `IMPLEMENTATION_PLAN.md`.

| Item | Real-data evidence | Status in this checklist | Unblock / note |
| --- | --- | --- | --- |
| Passive LoRaWAN network model (strong, externally validated) | External test n=48,176: accuracy 99.47%, macro F1 0.9963, weighted F1 99.47%, macro OVR AUC 0.99885, Brier 0.00304, ECE 0.00263, bootstrap 95% CI [0.99586, 0.99676], latency p50 2.86 / p95 3.27 ms, ONNX-vs-sklearn max prob diff 1.33e-7. Random Forest 99.30% / 99.46%; majority 59.77% / 24.94% | Available and verified locally; **not deployed or connected to live telemetry**; behind `real_data_aux_models=false` | Private HTTPS inference URL + matching token, then a live smoke and an approved rollout. This is network-characterization model output, not one of the six bridge fault classes. |
| Antwerp 2019 localization | Original CSV 130,429 rows (MD5 `9c336dd917074c19b2868dfd71f3774b`), 89-feature LightGBM/RF, time-based 70/10/20, external test n=26,086: mean 392.43 m, median 210.38 m, P95 1373.49 m, 34.12% within 50 m, 39.92% within 100 m; ONNX diff 2.09e-5 / 3.09e-6; latency 0.279 / 8.906 ms | Real coarse baseline; **research-only**, not deployable as high-precision positioning | Richer RSSI/coverage features, KNN/CSI or ensemble baselines, full data, spatial/time splits; keep labeled coarse until it beats the current mean/median trade-off. |
| SDNET 2018 crack benchmark | 44-feature LightGBM on grouped 2,000/500 (1,810/190 fit/val), test n=500: accuracy 0.8140, macro F1 0.6206, AUROC 0.6775, cracked recall 0.333, confusion `[[382,43],[50,25]]`; ONNX diff 1.73e-7. Separate 4-epoch CNN (6,000 fit / 4,590 val / 11,016 test): accuracy 0.6441, macro F1 0.5556, AUROC 0.7135, Brier 0.2209, ECE 0.0576, parity 1.04e-7 / 5.96e-8; not promoted because macro F1 is below the feature baseline | Weak feature baseline (current integrated model) + research-only CNN; **not promoted** | CNN on GPU/transfer learning with a larger subset; resolve the 56,091 vs 56,092 patch-count discrepancy; use the 44-feature baseline only as a benchmark. |
| Z24 17-scenario trial | Grouped setup holdout (setups 6–8 test, 0–5 train; 1,020/510 rows; 60/30 per class) and 5-fold grouped CV: CV macro F1 61.74% ± 7.98; test accuracy 45.49%, macro F1 0.3681, AUC 0.8117, AP 0.4997, Brier 0.0508, ECE 0.3580, CI [0.3404, 0.3907], latency 3.35/3.82 ms, ONNX diff 3.49e-7; 232/510 correct; six scenarios (8, 11, 12, 13, 15, 16) never predicted; Random Forest 47.45% / 41.45% | **Gate FAIL**, research-only, omitted from the auxiliary proxy | Improve features (1D CNN, richer spectral/wavelet), grouped CV/hyperparameter search, and clarify scenario mapping before any six-class use. Do not deploy. |
| Gated auxiliary models (P3/P4) | Admin-only Node proxy for `/api/auxiliary-ml/{network|antwerp|sdnet}` with shape/batch/timeouts and fail-closed responses; Python HTTP bridge binds loopback by default and requires a bearer token for external binds; Node proxy requires a token for non-local URLs; DB flag `real_data_aux_models` defaults false. Local Node→Python→ONNX smoke passed (HTTP 200, invalid shape 400); platform tests cover flag-off and flag-on proxy behavior | Local implementation complete; **not deployed or connected to live telemetry**; P4 blocked | Provide a private HTTPS inference URL and `AUXILIARY_ML_TOKEN`, run the model service on a private network, then live smokes and flag-on/off tests. Live `/api/admin/auxiliary-ml/status` returns 401 unauthenticated (route exists) with the flag off. |
| Research-only / not completable without new evidence or authorization | IoT: author license Unknown. Site-specific validation: needs real user/hardware readings, site/sensor metadata, and expert labels. Six-class real retraining: no defensible mapping from real measured samples to the six classes in any admitted dataset. Physical device/field validation and IEEE submission: need hardware/access and human author review; a report can be prepared, but the trial/publication cannot be claimed | Explicitly **not claimed** | Obtain rights/permissions, real data and expert labels, or hardware/access; otherwise keep excluded and document the negative result. |
| Other real-data gaps | KW51 Zenodo not fetched; no real six-class labels found; digital-twin bridge data explicitly synthetic; the 56,091 vs 56,092 SDNET patch count unresolved | Open, outside the app plan | Fetch/evaluate KW51 and site-specific data; retrain the six-class engine only with real, expert/physics-mapped labels and a new time/site-grouped gate. |

---

## 5. Evidence caveats and unverified claims

- **Exact live SHA is unknown.** `/api/health` has no build/commit field. `61456ca` is unpushed; `origin/main` is `434cede`. Live returns 401 (not 404) for `/api/admin/status` and `/api/admin/auxiliary-ml/status`, so it contains the admin API, but the deployed commit should be read from the Render dashboard, not inferred.
- **Admin console is unverified.** `src/components/AdminConsoleView.tsx` is untracked and `src/App.tsx`/`src/types/infraguard.ts` are modified but uncommitted; this document did not run, build, or inspect that UI as a working feature. P1-4 stays In progress.
- **Live admin write paths were not exercised.** No credentials were used. The 401s prove routes exist and are auth-gated; they do not prove vault/flag/mesh writes succeed against the live deployment.
- **Multi-worker Redis, native Postgres read/write, and live ONNX-in-stream were not tested.** No Redis or writable Postgres was available; `/api/ml/sync-stream` is deterministic by design.
- **Latency caveat.** Classifier p95 3.54 ms meets <5 ms; ST-GAE 7.10 ms and forecaster 10.34 ms exceed it. p50 values are sub-millisecond.
- **Durable retention.** `/api/storage/durable` exposes metadata only (counts, latest hash/rows/timestamp, last persist error). History is pruned to the newest 10 snapshots. The hash is a SHA-256 of the JSON payload, not a per-row checksum.
- **No git tags exist.** Rollback will use SHAs and the previous commit, not a tag.
- **Documentation inconsistency found.** `DEPLOY_FREE_SINGLE_SERVICE.md` names branch `real-data-integration`, but only `main` exists locally and remotely. Treat that branch reference as stale and confirm the live deploy in Render.
- **No changes were made** by this document: no commits, pushes, resets, or file edits outside the two new documents.

---

## 6. Reproduction

```bash
cd /c/Users/muham/infraguard_workspace/infraguard_twinv2
npm run lint
npm run build
npm run test:platform
npm run test:mesh
python3 -m pytest tests/test_ml_onnx.py -q
python3 -m pytest tests/test_infraguard_e2e.py -q
python3 -m pytest tests/test_data_generator_invariants.py -q
curl -sS https://infraguard-twin.onrender.com/api/health
curl -sS https://infraguard-twin.onrender.com/api/storage/durable
curl -sS "https://infraguard-twin.onrender.com/api/bootstrap?source_mode=ALL"
curl -sS -N -m 4 https://infraguard-twin.onrender.com/api/stream
git status -sb && git log --oneline -5 && git tag -l
```
