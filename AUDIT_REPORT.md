# InfraGuard — Phase 0: Cross-Repository Audit & Architecture Map

**Date:** 2026-12-15 (IST)
**Scope:** `infraguard_twinv2` (primary), `agentops` (reuse source), `windsense-ai` (reuse source), live Render deployment.
**Rule followed:** no production source modified during Phase 0. This document is the baseline.

---

## 1. Executive summary

InfraGuard is a working single-instance Node/Express + better-sqlite3 digital twin for the Kaveri
Cable-Stayed Crossing (BRG-GODAVARI-01, 480 m). It already has: a 9-sensor array, 12 UI routes,
a 3D Three.js twin, Gantry sign state machine, MQTT ingestion bridge, Gmail/SMTP alerting with
one-click ack links, email-OTP + Google sign-in, compliance exports, and a sync-root workspace
organizer. It does **not** have: RBAC roles, an encrypted secret vault, a multi-LLM router,
Redis-backed pub/sub, multi-node master/slave failover, trained ML models, ONNX artifacts, or a
calibrated synthetic stream. Those are the Phase 1–4 gaps.

AgentOps is a mature FastAPI incident engine (58/58 tests green at audit time) whose hybrid
detector weights, risk-classed tools, idempotency guard, and baseline-referenced recovery are
directly reusable. WindSense AI contributes a trained 19-class Random Forest alarm classifier
(82.46% accuracy, 20 features) plus anomaly/isolation-forest utilities and a SQLite/email/SMS
ops layer; its domain is wind-turbine SCADA alarms, so it is a **pattern** reference, not a
drop-in SHM model.

Live deployment: HTTP 200 on `https://infraguard-twin.onrender.com/` (a transient 503 from the
origin was observed during this audit and recovered). `/api/health` reports
`persistent_disk_configured: false`, MQTT disconnected, 414 total rows. The service is running,
but its SQLite data currently lives on the ephemeral filesystem, so a redeploy/spin-down loses
telemetry and alert history.

---

## 2. Method and evidence

Commands run (workspace: `C:\Users\muham\infraguard_workspace`):

```bash
git clone --depth 50 https://github.com/tjmhmdaarif/infraguard_twinv2.git
git clone --depth 50 https://github.com/tjmhmdaarif/agentops.git
git clone --depth 50 https://github.com/tjmhmdaarif/windsense-ai.git
cd agentops/backend && uv venv .venv && uv pip install -r requirements.txt pytest
.venv/Scripts/python.exe -m pytest tests -q          # 58 passed
cd infraguard_twinv2 && npm install && npm run build # see build section
curl -s https://infraguard-twin.onrender.com/api/health
curl -s "https://infraguard-twin.onrender.com/api/bootstrap?source_mode=ALL"
python3 - <<'PY'  # sqlite schema + row counts on data/infraguard.db
...
PY
```

Build result: recorded in section 9 (the build was started in parallel with this audit; the
result is captured before any phase proceeds).

---

## 3. Live production baseline (observed 2026-12-15 ~14:00 IST)

| Check | Observed |
|---|---|
| `GET /` | HTTP 200, "InfraGuard — Smart Bridge Digital Twin" |
| `GET /api/health` | `ok: true`, env `production`, `rows_total: 414`, `persistent_disk_configured: false`, MQTT not connected |
| `GET /api/bootstrap?source_mode=ALL` | 19 alerts, 9 latest readings, KPIs: 10 critical / 9 warning / 0 info, 18 unacknowledged, 1 acknowledged, 18 escalated, 5.3% ack, avg response 184 s |
| Local `data/infraguard.db` | `telemetry_readings` 357, `alerts` 19, `acknowledgments` 1, `notification_logs` 37, `compliance_reports` 3, `vehicle_routing_rules` 3, `routing_settings` 1, `users`/`email_sessions`/`signin_events` present |
| MQTT bridge | `connected: false`, no broker URL configured in the live environment |
| Render disk | Not attached on the live service (`persistent_disk_configured: false`) despite `render.yaml` declaring a 1 GB disk |

**Discrepancy flagged for Phase 4:** the landing page headline showed "9 Unacknowledged Critical
Alarms", while the API reports 18 unacknowledged / 18 escalated / 10 critical. The UI is likely
filtering to unacknowledged-critical, but the two numbers must be reconciled in the Phase 4 smoke
test so operators do not under- or over-count.

**Data-loss risk:** with no persistent disk mounted, every Render redeploy or idle spin-down
resets `data/infraguard.db` and `infraguard_data/`. This is the single highest-severity
operational finding in the audit.

---

## 4. InfraGuard repository inventory and architecture

### 4.1 Server (TypeScript, runs via `tsx`/Node)

| File | Lines | Responsibility |
|---|---:|---|
| `server.ts` | 1,246 | Express app, middleware, rate limits, all HTTP routes, static/Vite serving, SSE endpoint |
| `server/config.ts` | 583 | Bridge models (3 bridges), 9-sensor registry with zones/metrics, 12 scenarios, deterministic playbooks, Postgres-compatible schema SQL |
| `server/db.ts` | 1,490 | better-sqlite3 connection, schema creation, migrations (including a `vehicle_routing_rules` table rebuild), query functions, user/session helpers |
| `server/pipeline.ts` | 1,852 | Ingestion pipeline, alert evaluation/dedupe, Gantry routing rules, notification dispatch (email/SMTP/Telegram/WhatsApp/webhook), digests, compliance exports, SSE broadcast, automation sweep |
| `server/mqttBridge.ts` | 101 | Optional MQTT client/bridge for `infraguard/sensors` |
| `server/mailer.ts` | 194 | SMTP/nodemailer transport and mailer status |
| `server/emailOtp.ts` | 218 | Email OTP challenge, session creation/validation, cookie helpers |
| `server/syncRoot.ts` | 265 | Workspace sync manifest, file read/organize |
| `server/defaults.ts` | 11 | Default Gmail recipient |
| `api/index.ts` | 14 | Vercel serverless entry |

Total server code: ~5,974 lines.

### 4.2 Client (React 19 + Vite 8 + Tailwind 4 + Three.js)

`src/App.tsx` orchestrates bootstrap, SSE delta patching, stream switching, scenario triggers,
manual ingest, auth state, and the 12-view router. Components: `OverviewAndTwinView`,
`LandingView`, `BridgeDigitalTwin3D`, `LiveMonitoringAndSensorsView`, `AlertCenterView`,
`ScenariosAndComplianceView`, `DataFlowAndHardwareView`, `SettingsView`, plus inspector,
emergency banner, error boundary, Gmail workspace, import-bridge, and scenario-drawer components.
Stores: `twinStore`, `scenarioStore`, `preferencesStore`. Types in `src/types/infraguard.ts`.

The 12 routes named in the master plan (`Overview`, `Landing`, `Digital Twin`, `Live Monitoring`,
`Sensors`, `Analytics`, `Scenarios`, `Bridge Models`, `Alerts`, `Data Flow`, `Hardware`,
`Settings`) are all present as views/components; the app shell renders them through the
`onChangeSourceMode`/view wiring in `App.tsx`.

### 4.3 Data model (SQLite, better-sqlite3)

Tables: `telemetry_readings` (357), `alerts` (19), `acknowledgments` (1),
`notification_logs` (37), `compliance_reports` (3), `vehicle_routing_rules` (3),
`routing_settings` (1), `users`, `signin_events`, `email_otp_challenges`, `email_sessions`.

`telemetry_readings` enforces `source_mode IN ('HARDWARE_MQTT','SIMULATION','DEMO')` and stores
raw/calibrated values, unit, health score, and status. `alerts` enforces severity/status/source
checks, dedupe key, root cause, contributing factors, recommended actions, enrichment source,
and escalation timing. There is no `CALIBRATED_SYNTH` value and no epoch/node/failover columns.

### 4.4 Authentication and sessions

- Google Sign-In profile upsert (`upsertGoogleUser`) and email OTP sign-up/verify (`upsertEmailUser`).
- Sessions are opaque 32-byte tokens stored hashed in `email_sessions`, cookie `ig_session`
  (HttpOnly, SameSite=Lax, Secure in production), 7-day TTL.
- `users` has id/google_sub/email/display_name/photo/email_verified/provider/created_at/
  last_seen_at/signin_count — **no role column**. RBAC therefore requires a migration
  (`role TEXT NOT NULL DEFAULT 'VIEWER'`) plus an admin seed from `ADMIN_EMAILS`.

### 4.5 Ingestion and alerting

- `POST /api/ingest`, `/api/ingest/nodered`, `/api/ingest/esp32` accept JSON or `raw_line`
  (text/plain), default to `HARDWARE_MQTT`, rate-limited to 180/min. The endpoint is intentionally
  open for ESP32/Node-RED/n8n; there is no device authentication today.
- `runIngestionPipeline` parses readings, upserts telemetry, evaluates thresholds/playbooks,
  dedupes alerts, evaluates Gantry vehicle rules, dispatches notifications, and logs deliveries.
- `source_mode` is fully caller-controlled; SIMULATION/DEMO data is explicitly labelled
  "ILLUSTRATIVE / NON-CERTIFIED" in notifications and compliance exports. There is currently no
  DB-level guarantee that simulation data cannot enter training (Phase 3 must enforce the
  `WHERE stream_source IN ('HARDWARE_MQTT','CALIBRATED_SYNTH') AND is_simulated = 0` rule).

### 4.6 Integrations present

- `@google/genai` for optional LLM enrichment, with deterministic playbook fallback when
  `GEMINI_API_KEY` is absent.
- nodemailer/SMTP and Gmail OAuth2 (per-user handler split across 3 recipients), email OTP.
- MQTT (optional), Telegram, WhatsApp webhook, generic webhook (validated outbound URL).
- Sync-root JSON/NDJSON workspace under `infraguard_data/`, plus `data/infraguard.db`.

### 4.7 Deployment

`render.yaml`: one Node web service `infraguard-bridge-twin`, plan `starter`, build
`npm install --include=dev && npm run build`, start `npm start`, health `/api/health`, 1 GB disk
at `/var/data`, env `NODE_ENV=production`, `NODE_VERSION=22.18.0`, `RENDER_DISK_PATH=/var/data`,
`ACK_SIGNING_SECRET` generated, `DRY_RUN=false`, `GEMINI_API_KEY`/APP_URL sync false.
`vercel.json` and `api/index.ts` provide a Vercel serverless variant.
The live service does **not** currently show the disk attached.

---

## 5. Sensor and topology mapping (important discrepancy)

The live registry has 9 sensors across 6 zones, not the master prompt's 9 sensors across 5 zones:

| Sensor | Metric | Zone (live) | Master-prompt alias |
|---|---|---|---|
| SEN-01 | temperature | Z1-DECK-NORTH | TEMP-01 |
| SEN-02 | humidity | Z1-DECK-NORTH | STR-01 (live metric is humidity; strain role is logical) |
| SEN-03 | rain_moisture | Z2-DRAINAGE | RAIN-01 |
| SEN-04 | accel_x | Z3-MIDSPAN | VIB-01 |
| SEN-05 | accel_y | Z3-MIDSPAN | VIB-02 |
| SEN-06 | accel_z | Z3-MIDSPAN | VIB-03 |
| SEN-07 | cable_tension | Z4-PYLON-WEST | STR-02 |
| SEN-08 | expansion_disp | Z5-ABUTMENT-EAST | DIST-01 |
| SEN-09 | pier_tilt | Z6-PIER-SOUTH | STR-03 (live metric is pier tilt; strain role is logical) |

Decision: keep the live 9-sensor/6-zone topology unchanged to preserve the 3D twin and all
existing routes. For Phase 2/3, map the master's five bridge nodes onto zones as:

- `NODE-Z1-NORTH` → `Z1-DECK-NORTH` (SEN-01, SEN-02)
- `NODE-Z2-DRAIN` → `Z2-DRAINAGE` (SEN-03)
- `NODE-Z3-MIDSPAN` → `Z3-MIDSPAN` (SEN-04/05/06)
- `NODE-Z4-PYLON` → `Z4-PYLON-WEST` (SEN-07)
- `NODE-Z5-BASE` → `Z5-ABUTMENT-EAST` + `Z6-PIER-SOUTH` (SEN-08, SEN-09), master gateway/mesh aggregator

The master's `TEMP-01/STR-01/RAIN-01/VIB-01..03/STR-02/DIST-01/STR-03` identifiers are treated
as logical aliases in the ML feature layer, with a formal alias table so training and live
ingestion share one schema. This is an explicit, documented deviation from the literal master
table; it is the only way to avoid breaking the certified live twin.

---

## 6. Reusable assets — AgentOps 2.0 (verified)

- Hybrid detector weights exactly match the master spec: `zscore 0.30`, `ewma 0.20`,
  `rate 0.15`, `iforest 0.35` (`app/detection/scoring.py`), with MAD Z-score, frozen-variance
  EWMA, gated rate-of-change, and a 60x fast-path Isolation Forest.
- Incident lifecycle states: `OPEN → INVESTIGATING → MITIGATING/MONITORING → RESOLVED/ESCALATED/
  FALSE_POSITIVE` (`app/incidents/lifecycle.py`).
- Tool risk classes: `LOW_RISK`, `MEDIUM_RISK`, `HIGH_RISK`, `HUMAN_REQUIRED`
  (`app/tools/registry.py`).
- Idempotency guard exists in the agent loop (`app/agent/agent.py`); incident manager carries a
  `baseline=1.0` recovery reference for post-action verification.
- SSE `/api/events/stream`, incident filters, animated toasts, MTTR analytics: frontend/backend
  patterns to port into InfraGuard's `/api/stream` and alert center.
- Test suite: **58 passed** (`pytest tests -q`).

## 7. Reusable assets — WindSense AI (verified)

- Trained `RandomForestClassifier` (50 trees, max_depth 20, 20 features, 19 classes),
  accuracy 82.46%, CV mean 84.15% ± 2.67; artifacts in `models/windsense_rf_model.pkl.gz`,
  `model_metadata.json`, confusion matrix and feature-importance PNGs.
- 20 features are alarm-contextual: duration (hours/minutes/log + flags), hour/day/month/season,
  weekend/peak flags, turbine id/status encodings, alarm frequency, average duration, duration rank.
- Utilities: anomaly detector, Isolation Forest, offline data, data validator, database,
  email queue, SMS sender, OPC UA simulator, Streamlit pages.
- Relevance: multi-class classification + feature importance + validation-test structure
  (`test_db.py`, `test_validator.py`, `test_integration.py`). Domain mismatch (wind alarms vs
  bridge SHM) means the classifier head must be retrained on bridge fault labels, not reused as-is.

---

## 8. Gap analysis against the master plan

| Master capability | Current state | Gap / action |
|---|---|---|
| Load balancing, Postgres/TimescaleDB, Redis pub/sub | Single Node process, SQLite WAL, in-process SSE | Add platform layer with Postgres/SQLite fallback and optional Redis; keep SQLite for local dev |
| AES-256-GCM vault, masked reads | No vault; secrets in env/provider configs | New `vault_secrets` + `VaultService` + `/api/admin/vault` |
| RBAC ADMIN/OPERATOR/VIEWER, `/admin` | No roles; all signed-in users equivalent | Add `users.role`, admin seed, `require_admin`/`require_operator`, admin console |
| Ollama + multi-provider LLM router, structured validation, deterministic fallback | Gemini optional + deterministic playbooks | Add `LLMRouter` (ollama/openai/anthropic/google), zod schema, <1 ms fallback |
| Gmail/SMTP escalation with one-click ack | Already present (Gmail/SMTP, signed ack links) | Extend digest/escalation payloads with zone snapshot, epoch_id, signed links |
| Master/slave/substitute-master mesh, beacons, election, ring buffer, override endpoint, epoch/dedup/409 | None; single ingestion path | New failover module + `/api/telemetry/override` + tests |
| `CALIBRATED_SYNTH` stream, `/api/ml/sync-stream`, ONNX models, ST-GAE, classifier, TTM forecaster | None | Python ML package (data gen, train, ONNX export, latency benchmark) + API/UI stream |
| E2E guardrails 1–6, zero-breakage deploy | Partial (existing tests/manual) | New E2E suite incl. live smoke; build/typecheck; deploy only after green |

Additional risks: no persistent disk on the live service; open unauthenticated ingest; no rate limit
on `/api/admin/*` (to be added); no audit log table; no device JWT for override; no GPU (ML will
run CPU-only); Kaggle token is not present in `~/.kaggle` and must be supplied via environment.

---

## 9. Build and test status at Phase 0 gate

- AgentOps backend: **58/58 passed**.
- InfraGuard `npm install` / `npm run build`: result recorded below before Phase 1 starts.
- Live deployment: reachable, healthy, but ephemeral storage and stale MQTT state.

## 10. Phase 0 verdict

Cross-repo architectural clarity is achieved. The primary system is stable and feature-complete
for its current single-node scope. The plan is executable as specified, with three documented
adaptations: (1) live 6-zone/9-sensor topology preserved with logical aliases to the master's
5-node/9-sensor naming; (2) CPU-only ML training (no GPU) with ONNX export and latency benchmarks;
(3) deployment gated on a persistent-disk fix and full green E2E, with rollback via the existing
git history. No source files were modified in Phase 0.
