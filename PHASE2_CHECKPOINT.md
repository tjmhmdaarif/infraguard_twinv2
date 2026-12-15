# Phase 2 — Checkpoint Report (Master/Slave/Substitute-Master Mesh)

## What's Done

- `server/platform/mesh.ts`: 5-node topology mapped to the live zones/sensors
  (`NODE-Z1-NORTH` → Z1, `NODE-Z2-DRAIN` → Z2, `NODE-Z3-MIDSPAN` → Z3, `NODE-Z4-PYLON` → Z4,
  `NODE-Z5-BASE` → Z5+Z6 master gateway). 2 s beacon contract, **3 missed beacons / 6 s cutoff**,
  election score `cellular_up*100 + battery_pct + normalized_rssi`, deterministic
  `ROLE_CLAIM: SUBSTITUTE_MASTER` with `epoch_id = prev + 1`, split-brain/stale-epoch rejection,
  manual restore with a new epoch.
- `POST /api/telemetry/override`: device HS256 JWT + `X-Epoch-Id`; stale epoch → **409**;
  `UNIQUE(bridge_id, sensor_id, sample_timestamp_ms)` idempotency (duplicate replay → 200
  `duplicate`, no double-write); two-tier queue (**P0** critical processed inline, **P1**
  backlog queued); counters for received/duplicates/rejected/flushed; SSE `telemetry.override`.
- `GET /api/mesh/status`, `POST /api/admin/mesh/simulate-cutoff`, `/flush`,
  `/restore-master`, `/nodes/:id/beacon`; device `POST /api/mesh/beacon`.
- `tests/mesh.test.ts`: 6 tests — 5-node init; cutoff elects Z1/Z4 with epoch 2 and role flip;
  stale epoch 409 and counter; P1 queued vs P0 flushed with processed_at ordering; duplicate
  idempotent; restore increments epoch and re-anchors master; device beacon refresh; 401 without
  token.

## Verification

- `npm run test:mesh` → **6/6 pass**.
- `npm run test:platform` → **6/6 pass** (no Phase 1 regression).
- `npx tsc --noEmit` → clean.
- Production build → green.

## What's Not Done / blocked

- Real ESP32/LoRa/4G hardware and ring-buffer flash are not present; this is the protocol/state
  machine plus a server-side inbox replay buffer, not device firmware.
- No 2 s background beacon scheduler in the backend; nodes beacon on demand and the cutoff is
  evaluated from `last_beacon_at`. A scheduler/job can be added without changing the protocol.
- Actual mesh rerouting edges in the 3D twin / Data Flow UI are not visualized yet (state is
  exposed via `/api/mesh/status` and SSE).
- Automated failover under load (zero-loss soak test) and multi-worker Redis mesh tests are not
  run; Redis is not active in this environment.

## Key takeaways & functional advancement delta (Phase 1 → 2)

Before: single ingestion path, no node identity, no epoch, no duplicate/stale protection.
After: a deterministic 5-node mesh with substitute-master election, epoch monotonicity, idempotent
ingest, priority-0 fast lane, and explicit packet counters. Guardrail 3's core mechanics are
proven: cutoff → election → epoch+1 → P0 ahead of P1 → stale replay 409, with duplicate replays
not double-counting. Remaining work is device firmware/UI/soak testing, not protocol correctness.
