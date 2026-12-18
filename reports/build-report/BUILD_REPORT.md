# InfraGuard — Complete Build Report (this build)

| | |
|---|---|
| **Build** | Simulated 5-node twin + window-based ML + dashboard panel (flag-gated, rollback-safe) |
| **Date** | 2026-12-18 (IST) |
| **Repo** | `C:/Users/muham/infraguard_workspace/infraguard_twinv2` (branch `main`) |
| **Commits in this build** | `cc809ff` → `2fb4a4f` → `1950f6f` → `76571f2` → `82b8e2f` → `72c60f8` |
| **Live new build** | `http://127.0.0.1:3998` (verified running; tick 25092, valid prediction, 5 nodes, master Z5, corpus 240) |
| **Original dashboard** | `:3999` — still running OLD code (a stale process holds the port; the new build could not bind it) |
| **ML service** | `ml_engine/window_service.py` on `:8103` (91-input ONNX + ST-GAE) |
| **Environment** | Windows 11, Node 26, Python `.venv-ml` (numpy/pandas/pyarrow/torch/lightgbm/onnxruntime/sklearn) |

> **Honesty note:** everything below is marked DONE / PARTIAL / BLOCKED exactly as evidenced by tests, commands, or live observation. Nothing here claims real-hardware or real-data results that were not produced.

---

## 1. What existed BEFORE this build (baseline)

From `PHASE4_CHECKPOINT.md` (Phase 0 baseline) and `REAL_DATA_PHASE_CHECKPOINT.md`:

- **App:** single-node prototype. Flat telemetry, MQTT disconnected, static env keys, **no** RBAC/vault/feature flags, **no** multi-node mesh, **no** ML engine in the app. Live Render service on the **Free plan with no persistent disk** (SQLite resets on redeploy).
- **ML workspace (separate, `infraguard_ml`):** four real-data models trained/exported offline —
  - Passive LoRaWAN network classifier (strong, externally validated),
  - Antwerp 2019 fingerprint localization (coarse),
  - SDNET 2018 crack benchmark (44-feature baseline weak; a CNN was trained but not promoted),
  - Z24 17-scenario trial (**gate FAIL**).
  These were **not** wired into the app and **not** deployed/connected to live telemetry.
- **Plan docs** (`IMPLEMENTATION_PLAN.md`, `PENDING_WORK_AUDIT_AND_PLAN.md`, `PLAN_CHECKLIST.md`, phase checkpoints) described the target: 4 phases (control-plane hardening → multi-node mesh → verified data + ML → guardrails/E2E/deploy) plus a real-data track, with feature flags, fallbacks, and a rollback runbook.

---

## 2. What was UPDATED in this build

### 2.1 ML engine (window-based, validated)
- Added **18 nonlinear/complexity vibration features** → classifier input **91** (68 static + 18 nonlinear + 5 ST-GAE). (~9 ms/window after entropy optimization.)
- Retrained with a persisted scaler/split (no refit skew): **macro-F1 0.982, macro-F2 0.976, MCC 0.968, critical-F2 1.0, gate PASS**. Promoted to `models/exported/`.
- `ml_engine/window_service.py` (:8103) loads the 91-input ONNX + ST-GAE and mirrors the offline evaluator: **300/300 (100%)** and **296/300 (98.7%)** match; a 240-window labeled corpus gives **48/48 (100%)**.
- `ml_engine/evaluate_ml.py` fixed for label/axis alignment + F2/MCC/critical-F2 + feature set; `train_pipeline.py` persists scaler/split.

### 2.2 Simulated 5-node twin backend (`server/twin/syntheticTwin.ts`)
- Replays the corpus across a 5-node mesh (Z1 deck-north, Z2 drainage, Z3 midspan, Z4 pylon-west, **Z5 abutment-east MASTER**), predicts per window via the ML service, drives master/slave/substitute election, and emits `twin.telemetry` + `ml_bridge` on `/api/stream`.
- Admin `POST /api/twin/control` (flag-gated `twin_simulated_network`, default **true**): steer scenarios (cable overload → CABLE_OVERLOAD, joint lockup → JOINT_LOCKUP, master cutoff → substitute master, enable/disable), stop/restart, max-blank fallback, shutdown.
- Wired in `server.ts` (`/api/twin/status` public, `/api/twin/control` admin), `initTwinSchema()` bootstrap, `DEFAULT_FLAGS.twin_simulated_network = true`.

### 2.3 Dashboard integration (`src/components/TwinNetworkPanel.tsx`)
- Mounted on the **Overview** (read-only, `admin={false}`) and in the **Admin console** (full controls, admin-gated).
- Shows: the 5-node topology/roles, **ML engine state** (real readiness), **mesh/failover** (master/substitute/epoch), **node topology**, and a **live event log** from `/api/stream`; polls `/api/twin/status` every 2 s; corpus selector.
- Two fixes so the UI never lies: tick sets `ml_ready/mlSource` from **live state** (external if 8103 healthy, else spawned) (`82b8e2f`); the panel's `/api/admin/mesh` fetch is **optional** so the status card can't get stuck "offline" (`72c60f8`).
- Mounted on Overview in `76571f2` (read-only) with controls left in Admin.

### 2.4 Tests / build / deploy
- `tests/twin.test.ts` — **5/5 pass** (stream+valid prediction, cable-overload steer, joint-lockup steer, cutoff→substitute→restore, disable/enable). Robustified (`1950f6f`) to wait for stopped + quiet before asserting.
- Platform **9/9**, mesh **7/7** (Redis on, seeded shared DB), `pytest ml_engine` **7 passed**, `tsc --noEmit` clean, `vite build` OK.
- New build run on **:3998** with `TWIN_ML_URL=:8103` + venv python — verified live (tick 25092, `ml_ready=True`, valid prediction, `fallback=False`, 5 nodes, master Z5, corpus 240).

### 2.5 Real-data aux models (local, flag-gated, NOT deployed)
- Admin-only Node proxy `/api/auxiliary-ml/{network|antwerp|sdnet}` + Python loopback bridge, behind DB flag `real_data_aux_models` (default **false**), fail-closed, shape/batch/timeout guarded. Local Node→Python→ONNX smoke passed (HTTP 200, invalid shape 400). **Not deployed or connected to live telemetry.**

---

## 3. Real screenshots (this build, live on :3998)

**3.1 Overview dashboard — new Twin Network panel (browser, :3998):**
![Overview 3998 with Twin Network panel](screenshots/overview-3998.png)
*Panel LIVE, ML event log streaming (331 entries at capture). Source: browser automation on :3998.*

**3.2 The same dashboard opened in Chrome (left tab) — InfraGuard Smart Bridge Digital Twin:**
![Chrome on 3998 — InfraGuard dashboard](screenshots/chrome-3998.png)
*Chrome tab on :3998; accessibility tree shows 159 elements including the Twin Network panel (description, ML engine "spawned", Mesh/failover "NODE-Z5-BASE", Node topology, Event log). Source: computer_use capture.*

---

## 4. Demo — how to run / test it

**View it (new build):**
- Open `http://127.0.0.1:3998/` in a browser (Overview shows the Twin Network panel; Admin console has full controls).
- Live status: `curl http://127.0.0.1:3998/api/twin/status` → `running`, `tick`, `ml.ready`, `ml.source`, `ml.last` (prediction/confidence/fallback), `mesh.node_count`, `mesh.master_id`, `corpus.windows_total`.
- Live stream (SSE): `curl -N http://127.0.0.1:3998/api/stream` → `telemetry` + `ml_bridge` events (per-node + ML predictions).

**Drive scenarios (Admin console, or via API):**
- Cable overload → expect `CABLE_OVERLOAD` (≈0.99+).
- Joint lockup → expect `JOINT_LOCKUP`.
- Master cutoff → expect a substitute master elected (epoch increments), then restore.
- Disable/Enable twin → stream stops/resumes.

**Run the tests:**
```
npm run test:twin        # 5/5 (twin + ML + failover + disable/enable)
npm run test:platform    # 9/9
npm run test:mesh        # 7/7 (needs Redis on + seeded shared DB)
python -m pytest ml_engine -q   # 7 passed
npx tsc --noEmit
npm run build
```

**Reproduce the ML service:** `python ml_engine/window_service.py` (venv `.venv-ml`) on `:8103`; then start the app with `TWIN_ML_URL=http://127.0.0.1:8103`.

---

## 5. Dashboard modules — what each shows / how it's verified

| Module | What it shows | Evidence |
|---|---|---|
| Overview (KPIs) | 15 unacked critical alarms, bridge health 85% CRITICAL, vibration/strain, sensors 9/9, 29 alerts, traffic density | Live `:3998` (Overview KPIs) |
| Twin Network panel (new) | 5-node mesh, ML engine state, mesh/failover, node topology, live event log, corpus | `:3998` + Chrome AX tree (159 elems) + `twin.test.ts` 5/5 |
| Mesh status | epoch, master, active substitute, override queue, per-node role/beacon/battery/RSSI; "Simulate Master Cutoff" | `mesh.test.ts` 7/7 (cutoff→substitute→restore, 409 stale, P0/P1, zero-loss soak) |
| Data Flow / Hardware | stream/source filters, mesh topology/role panel, substitute-promotion banner, cutoff button | `mesh.test.ts` 7/7 |
| Alerts | 29 alerts (10 critical / 9 warning / 0 info), ack/escalation, signed ack links | `/api/bootstrap` (19 alerts, 18 unacked) |
| Sensors / Analytics / Bridge Models / Scenarios | sensor readings, analytics, bridge models, scenario triggers | app routes (live 200) |
| Admin console (new) | System/Flags/Vault/Mesh/Audit (admin-gated) | platform 9/9 (RBAC matrix, vault at-rest/masked, LLM fallback, flag toggles w/ audit, aux flag defaults, pub/sub→SSE) |

---

## 6. Backend + Gmail dispatch — how it works, what's failing, what to do

### 6.1 How the pipeline / dispatch works
- Ingest (`/api/ingest` or MQTT) → deterministic pipeline → alert record → `dispatchAlertNotifications` (`server/pipeline.ts`).
- **Routing tiers (3):**
  1. **LIVE CRITICAL** (or forced live) → configured Gmail recipients (assigned by alert-ID rotation: `23ec066/074/105@drngpit.ac.in`) **+ Telegram + WhatsApp**.
  2. **ESCALATION** (SLA due) → `escalation_gmail` (or assigned/first recipient) **+ Telegram + WhatsApp**, with the **bridge traffic/gantry rule** appended and a **signed one-click ack/dispatch link** (updates the incident ledger and halts SLA escalation).
  3. **DUPLICATE_TEST** (SIMULATION/DEMO auto runs) → isolated `duplicate_test_gmail` (so test emails don't hit real people).
- **Transports:** shared SMTP (`isSharedMailerConfigured`) **or** Gmail API (`sendGmailViaApi` with an OAuth access token). If neither → **fail-closed**: logs `QUEUED/FAILED` with "No Gmail OAuth token and no shared SMTP sender configured" — it does **not** send and does **not** guess.
- **Telegram/WhatsApp are simulated** (`sendTelegramMessage`/`sendWhatsAppWebhook` return `simulated:true`, logged `DRY_RUN "[SIMULATED DEMO]"`).
- Every send is logged (delivery id, alert, profile mode, channel, recipient, status SENT/FAILED/QUEUED/DRY_RUN, attempts, error, transport, payload preview with the ack URL).

### 6.2 What is failing / not proven (honest)
- **Live Gmail send not verified with real credentials** — no deployed Gmail OAuth token / shared SMTP sender in the live env. The routes exist and are auth-gated (401 anonymous / 403 non-admin), but a live `SENT` with real creds has not been exercised. (This is the same reason the plan marks "live provider routing not exercised with real keys.")
- **Telegram/WhatsApp are simulated**, not real — fine for demo, not a real alert channel.
- **Render persistent disk BLOCKED** — Free plan has no disk (paid Starter required to attach one); SQLite resets on redeploy unless Neon snapshot-only durability is accepted.
- **Multi-worker Redis mesh not tested** — the Redis pub/sub path exists but hasn't been exercised across 2 workers (no Redis available in that test).
- **`:3999` still runs OLD code** — a stale process holds the port (unkillable from this namespace); the new build is on `:3998`.
- **Six-class engine is SYNTHETIC** (`CALIBRATED_SYNTH`, `is_simulated=0`) — strong on its own distribution, not real-world validated.
- **Real-data aux models not deployed/connected** — need a private HTTPS inference URL + `AUXILIARY_ML_TOKEN`.

### 6.3 Solutions — already implemented vs future plan

**Already implemented (to tackle the above):**
- Feature flags off-by-default with deterministic fallback (`real_data_aux_models=false`, `twin_simulated_network=true`); **fail-closed** (no guessed data; "unavailable / no auxiliary inference").
- Rollback runbook (`docs/ROLLBACK_RUNBOOK.md`) via SHAs/previous commit (no tags).
- Durable snapshots / Neon dual-write with exponential backoff + Redis pub/sub client separation (`7da7e31`, `f430ac1`).
- Simulation/demo isolation (DUPLICATE_TEST → separate recipient; Telegram/WhatsApp simulated).
- Notification logging (every send/attempt recorded with error + transport).
- Mesh isolation test (`21703d7`) for reproducible runs.

**Future plan:**
1. **Gmail on live:** sign in with Google (OAuth token) or configure the shared SMTP sender in the live env → then live escalation mail sends `SENT` (re-verify with a forced live dispatch).
2. **Persistent disk:** upgrade Render to Starter + attach 1 GB disk (`/var/data`), redeploy, verify `persistent_disk_configured:true` and survival across redeploy — **or** accept Neon snapshot-only durability and stop claiming zero data loss (free).
3. **Multi-worker Redis:** run platform+mesh suites with `REDIS_URL` against local Docker Redis + a 2-worker instance; verify cooldown/toast/resolution propagation + in-process fallback.
4. **Move new build to :3999:** clear the stale holder (or restart the service) and re-bind `:3999`, then re-verify status + panel.
5. **Aux models deploy:** private HTTPS inference URL + `AUXILIARY_ML_TOKEN` → model service on a private network → live smokes → flag-on/off tests (keep default off).
6. **Real six-class ML:** retrain only with real, expert/physics-mapped labels and a new time/site-grouped gate (Z24/KW51/site data); do not promote until the gate passes (Z24 currently FAIL).

### 6.4 Real-data aux model status (separate track)
| Model | Result | Status |
|---|---|---|
| Passive LoRaWAN network | acc 99.47%, macro-F1 99.63% (real holdout n=48,176) | Strong; **not deployed/connected** (needs private endpoint + token) |
| Antwerp 2019 localization | mean 392 m / median 210 m / P95 1373 m | Coarse baseline; research-only |
| SDNET 2018 cracks (44-feat baseline) | acc 0.814, macro-F1 0.621, cracked recall 0.333 | Weak baseline; integrated benchmark only |
| SDNET CNN | macro-F1 0.556 (below baseline 0.621) | **Not promoted** (research-only) |
| Z24 17-scenario | macro-F1 0.368, 6/17 classes never predicted, acc 45.49% | **Gate FAIL**; research-only, not deployed |

---

## 7. Honest caveats / what is NOT claimed
- No real-hardware or real-data field validation was performed; the six-class engine and twin are **synthetic** (`CALIBRATED_SYNTH`, `is_simulated=0`).
- The 3999 dashboard is **old code** (stale holder); the new build is on 3998.
- Live Gmail send, multi-worker Redis, and real aux-model inference are **not proven** (credentials/endpoint/paid disk not available).
- Render persistent disk is **blocked** on the Free plan (paid needed).

---

## 8. Reproduction / full test commands
```
npm run lint            # tsc --noEmit
npm run build           # vite build
npm run test:platform   # 9/9
npm run test:mesh       # 7/7 (Redis on + seeded shared DB)
npm run test:twin       # 5/5 (SQLite-only, clean temp DB, TWIN_ML_URL=:8103)
python -m pytest ml_engine -q          # 7 passed
python -m pytest tests/test_ml_onnx.py -q
python -m pytest tests/test_infraguard_e2e.py -q
curl -s http://127.0.0.1:3998/api/twin/status
curl -N -m 4 http://127.0.0.1:3998/api/stream
```

---

## 9. Future roadmap (summary)
1. Live Gmail/SMTP on the deployed env → prove real escalation sends.
2. Render Starter + disk (or Neon snapshot-only, drop the zero-data-loss claim).
3. Multi-worker Redis mesh validation.
4. Re-bind the new build to :3999 (clear stale holder).
5. Private aux-model endpoint + token → deploy aux models behind the flag.
6. Real six-class retraining with expert labels + a new grouped gate.
