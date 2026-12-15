# InfraGuard — Implementation Plan (Phases 1–4)

**Derived from:** `AUDIT_REPORT.md` (Phase 0). **Rule:** every phase ends with a checkpoint report
and a green verification suite before the next phase starts. All new capabilities are behind
`FEATURE_FLAGS` and can be disabled in <60 seconds with deterministic fallback.

## Feature flags (read at startup, hot-reloadable via admin)

| Flag | Default | Purpose | Fallback |
|---|---|---|---|
| `vault_rbac` | true | Vault + role enforcement | Deny `/api/admin/*`; existing single-user behavior for read-only views |
| `multi_llm_router` | true | Ollama/OpenAI/Anthropic/Google routing | Deterministic rule engine |
| `multi_node_failover` | true | Master/slave/substitute election + override ingest | Single-node ingestion, 409 on stale epochs |
| `elephant_goldfish_ml` | true | ONNX goldfish/elephant path | Statistical thresholds + ST residual heuristics |

## Phase 1 — Control plane hardening

1. **Storage abstraction** (`server/platform/storage.ts`): SQLite WAL default; optional Postgres
   when `DATABASE_URL` is set (pooled, `DATABASE_URL` from Render). Telemetry inserts remain
   parameterized; schema SQL already Postgres-compatible in `config.ts`.
2. **Pub/sub** (`server/platform/pubsub.ts`): in-process bus by default; Redis (ioredis or
   `redis` package) when `REDIS_URL` is set. `broadcastSse` publishes; a local subscriber feeds
   local SSE clients, so multiple workers share cooldowns, toasts, and resolution events.
3. **Vault** (`server/platform/vault.ts`): `vault_secrets` table with AES-256-GCM
   (random 12-byte IV, 16-byte tag), key from `VAULT_MASTER_KEY` (base64, 32 bytes; dev-only
   ephemeral key with warning). API: `GET /api/admin/vault` (masked `sk-...9f2a`), `POST`
   (store), `DELETE`. Decryption only inside `LLMRouter` and `NotificationDispatcher`.
   Access writes `audit_log`.
4. **RBAC** (`server/platform/rbac.ts`): migrate `users` with `role` (`ADMIN`,`OPERATOR`,
   `VIEWER`); seed admins from `ADMIN_EMAILS`; `requireAuth`, `requireOperator`,
   `requireAdmin`. `/admin` console route + API for vault, flags, nodes, thresholds, audit logs.
   Existing user portal keeps Overview/Twin/Live/Sensors/Analytics/Alerts + acknowledgment and
   preferences.
5. **LLM router** (`server/platform/llmRouter.ts`): providers ollama (default,
   `http://localhost:11434/v1`), openai, anthropic, google; zod-validated structured incident
   summary; tool allowlist; timeout/rate-limit/malformed fallback to deterministic rule engine
   in <1 ms. Gmail/SMTP escalation sends zone snapshot, `epoch_id`, signed ack/dispatch links.
6. **Tests:** `test_vault_rbac.py`-equivalent (Node test runner or vitest? The repo has no test
   runner; use Node's built-in `node:test` + `tsx` to avoid new deps), `test_llm_router`,
   `test_sse_pubsub`.

## Phase 2 — Multi-node mesh

1. `server/platform/failover.ts`: node registry (5 nodes per the audit mapping), 2 s beacons,
   3-beacon (6 s) cutoff, election score `cellular_up*100 + battery_pct + normalized_rssi`,
   `ROLE_CLAIM: SUBSTITUTE_MASTER` with `epoch_id = prev+1`, split-brain rejection.
2. `POST /api/telemetry/override`: device JWT (HS256, `DEVICE_JWT_SECRET`) + `X-Epoch-Id`;
   stale epoch → 409; `UNIQUE(bridge_id, sensor_id, sample_timestamp_ms)` upsert; two-tier
   priority queue (P0 critical alarms, P1 gzipped backlog); flush on reconnect.
3. UI: "Master Base Station Cutoff" scenario; highlight substitute promotion and mesh rerouting
   in Data Flow/Hardware/3D twin.
4. Tests: beacon loss → election; override ordering; duplicate suppression; stale epoch 409;
   zero-loss accounting.

## Phase 3 — Verified data + Elephant–Goldfish ML

1. `ml_engine/generate_calibrated_data.py`: PSD/modal priors from Z24/KW51 when downloadable,
   built-in physics priors otherwise; 500,000-row ZSTD parquet, float32, 9 sensors + traffic/
   weather exogenous, labels 0–5 per the master spec. Strict label definitions (isolated sensor
   fault vs thermal drift vs cable overload vs joint lockup vs master cutoff).
2. `ml_engine/train_pipeline.py`: Goldfish hybrid scorer (AgentOps weights); ST-GAE
   (GATv2 + 1D TC) trained on normals only; multi-class classifier (LightGBM or ONNX-convertible
   head) with promotion gate macro F1 ≥ 0.94 and 100% recall on classes 3/4; 30-min/64-step
   forecaster (context 512). Export ONNX, benchmark p50/p95 latency (<5 ms target).
3. `CALIBRATED_SYNTH` source mode: DB rebuild to extend the CHECK constraint, API type update,
   UI stream selector, `/api/ml/sync-stream` streaming through ONNX into SSE and the twin.
4. Training-data isolation: all ML reads filter `source_mode IN ('HARDWARE_MQTT','CALIBRATED_SYNTH')
   AND is_simulated = 0`; SIMULATION/DEMO excluded by construction and by test.
5. Tests: `test_ml_onnx.py` (schema, latency, recall gate, stream isolation), data generator
   invariants, ONNX runtime smoke.

## Phase 4 — Guardrails, E2E, deployment

1. `tests/test_infraguard_e2e.py` (or `test_e2e.test.ts`): the six guardrails exactly as specified
   — single-sensor isolation without bridge closure; multi-node distress → Emergency Only/Close
   Bridge + HUMAN_REQUIRED email; cutoff → substitute election → priority flush → 409 replay;
   LLM outage/malformed → <1 ms deterministic fallback; vault ciphertext + 403 for VIEWER/OPERATOR
   on `/api/admin/*`; live smoke.
2. `npm run build`, `tsc --noEmit`, full test suite, rollback plan (previous git tag / Render
   redeploy of last known good).
3. Persistent disk: verify `RENDER_DISK_PATH` is attached on the live service; if not, fix
   `render.yaml`/service settings before deploying (highest-severity finding).
4. Deploy via `git push origin main` only after green; post-deploy `/api/health`, bootstrap counts,
   SSE connect, ack link, and 12-route smoke.
5. Final cumulative advancement matrix (Reliability, AI/ML accuracy, inference latency, security,
   autonomous escalation) Phase 0 → 4.

## Execution order and gates

- Phase 1: implement → unit tests → checkpoint → Phase 2.
- Phase 2: implement → failover/idempotency tests → checkpoint → Phase 3.
- Phase 3: data → train/export/benchmark → API/UI stream → isolation tests → checkpoint.
- Phase 4: E2E → build/typecheck → deploy → live smoke → final report.

**Blockers that will be reported, not hidden:** no GPU (CPU training), optional external services
(Ollama/Redis/Postgres) not required for default fallback, Render credentials/deploy permissions
handled only through the existing GitHub push if the service is linked, and the live service's
missing persistent disk must be resolved before any deploy claims zero data loss.
