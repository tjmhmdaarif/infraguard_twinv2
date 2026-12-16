# InfraGuard — Rollback & Data Recovery Runbook

**Scope:** how to roll back the app and recover durable data on the Render-free / Neon-snapshot deployment.
**Last verified:** 2026-12-16 (IST) against commit `61456ca` and `https://infraguard-twin.onrender.com`.
**Rule:** documentation only. This runbook does not modify code, tests, `package.json`, or git history. Every command below is safe to run read-only unless it is explicitly a change step; change steps are numbered and should be executed one at a time.

---

## 1. Current good commit and how to find the previous good one

### 1.1 Current good commit

- **`61456ca`** — local `main` HEAD. It is **test-only**: `tests/mesh.test.ts` (+104 lines, the 1280-unique/250-duplicate zero-loss soak) and `tests/test_data_generator_invariants.py` (+95 lines, 5 invariants). It changes no runtime source.
- Runtime-equivalent to **`434cede`**, which is `origin/main` HEAD. `61456ca` is unpushed, so production is not behind it in behavior; only the new tests are missing from the remote.
- Last recorded successful deploy: **`ad38537`** (`fix(bun): lock nodemailer entries for frozen installs`), per `REAL_DATA_PHASE_CHECKPOINT.md` (2026-12-15). Live `/api/admin/status` and `/api/admin/auxiliary-ml/status` now return **401** (routes exist, auth required) instead of the 404 reported for the old build, so the live build includes the admin API; the exact deployed SHA is **not** exposed by `/api/health`.
- **No git tags exist** (`git tag -l` returns empty). Use SHAs, not tags.

### 1.2 How to find the previous good commit

```bash
cd /c/Users/muham/infraguard_workspace/infraguard_twinv2

git status -sb                 # branch and ahead/behind origin
git log --oneline -20          # recent history, newest first
git log --oneline --decorate -20
git log -1 --format='%H %ad %s' --date=iso   # exact current commit
git diff --stat 61456ca~1 61456ca            # what the HEAD commit changes
git show --stat 434cede                      # what origin/main HEAD changes
git tag -l                                   # expected: empty
git branch -r --contains <sha>               # which remotes contain a SHA
git merge-base --is-ancestor <candidate> HEAD && echo "ancestor"
```

Observed results:

- `61456ca` = `test: add mesh soak and calibrated dataset invariants` (2026-12-16 22:38 IST).
- `434cede` = `fix: label calibrated stream inference accurately` — `origin/main` HEAD.
- `ad38537` exists in history and is the last deploy recorded in the checkpoint.
- `61456ca` is **not** on `origin/main`; `main` is ahead by 1.
- If you need the commit before the calibrated-stream work, walk back with `git log --oneline` and inspect with `git show --stat <sha>`; there is no tag to jump to.

**Rule:** pick the target by inspecting the diff, not by assumption. A test-only commit is not a rollback candidate for runtime behavior.

---

## 2. Pre-flight (before any rollback or data restore)

1. **Record current state** (read-only):

   ```bash
   curl -sS https://infraguard-twin.onrender.com/api/health
   curl -sS https://infraguard-twin.onrender.com/api/storage/durable
   curl -sS "https://infraguard-twin.onrender.com/api/bootstrap?source_mode=ALL" -o boot-before.json
   curl -sS -N -m 4 https://infraguard-twin.onrender.com/api/stream | head -3
   git status -sb && git log --oneline -5
   ```

   Expected at last check: health `ok:true`, `rows_total:414`, `persistent_disk_configured:false`, `durable_database_provider:"postgres_snapshot"`; durable `configured:true`, `history_count:10`, `last_snapshot.row_count:414`, `last_persist_error:null`; SSE `event: connected`.

2. **Take a fresh snapshot/export first.** `/api/storage/durable` is metadata only, so also export the durable payload directly (see §6.3) and copy the local SQLite file if you have access:

   ```bash
   mkdir -p rollback-$(date -u +%Y%m%dT%H%M%SZ)
   # if you can read the container filesystem:
   cp data/infraguard.db rollback-<ts>/infraguard.db
   # Neon payload (adjust host/database/user from DATABASE_URL; do not print the password):
   psql "$DATABASE_URL" -c "SELECT snapshot_hash, row_count, created_at FROM infraguard_snapshot_history ORDER BY created_at DESC LIMIT 10;" > rollback-<ts>/history.txt
   psql "$DATABASE_URL" -c "SELECT payload FROM infraguard_sqlite_snapshots WHERE snapshot_id = 1;" > rollback-<ts>/snapshot.json
   ```

   Verify the export is non-empty and `row_count` matches `/api/health` (414 at last check).

3. **Classify the incident:** bad code, bad config/flag, bad data/ingest, or infrastructure (disk/spin-down). Code rollback fixes only the first. Data corruption needs §6. A flag problem needs §5.

4. **Decide the target:** previous good SHA (usually `434cede` or `ad38537`), or the parent of the bad commit (`<bad>^`). Confirm with `git diff --stat <target> <bad>`.

---

## 3. Roll back the app (code)

### 3.1 Option A — revert (default on a shared branch)

```bash
cd /c/Users/muham/infraguard_workspace/infraguard_twinv2
git fetch origin
git status --short                 # commit any unrelated work first; do not revert with a dirty tree
git log --oneline -10

git revert --no-edit <bad-sha>
# for a range, e.g. the last two commits:
# git revert --no-edit <oldest>^..<newest>

npm ci
npm run lint
npm run build
npm run test:platform
npm run test:mesh
python3 -m pytest tests/test_ml_onnx.py tests/test_infraguard_e2e.py -q

git push origin main
```

Expected: `tsc --noEmit` exit 0; build `✓ built in ~12s`; platform 8/8; mesh 7/7; pytest 6 passed and 5 passed. Render auto-deploy is on for the linked service, so the push should trigger a deploy; if not, use §3.3.

### 3.2 Option B — reset to the previous good commit (only if you own the branch and have no unpushed work)

```bash
git status --short                 # must be clean, or stash/commit intentional work
git fetch origin
git reset --hard 434cede           # or the verified previous good SHA
git push --force-with-lease origin main
```

Warnings: `--force-with-lease` still rewrites shared history. Coordinate first. `61456ca` is test-only and unpushed, so resetting it locally does not change production unless you push. If the bad commit is `61456ca`, there is no runtime rollback needed; investigate why it was deployed.

### 3.3 Redeploy via the linked Render service (or manual deploy)

- **Auto-deploy:** push to the connected branch (`main`). Render builds and deploys automatically.
- **Manual:** Render Dashboard → service `infraguard-bridge-twin` → **Deploys** → deploy the latest commit / the branch containing your rollback commit, or use the configured deploy hook if one exists. Check the service's deploy log for the build result and the live SHA.
- **Free-service settings** (per `DEPLOY_FREE_SINGLE_SERVICE.md`; the live service is Free with no disk, so use service settings, not `render.yaml`, which still declares `starter` + a 1 GB disk):
  - Build: `npm install --include=dev && npm run build && pip install -r ml_service/requirements.txt`
  - Start: `node server.ts`
  - Root directory: empty (repository root)
  - Env: `FEATURE_FLAGS={"real_data_aux_models":false}` unless a deliberate forward change requires otherwise; `INFRAGUARD_AUX_LOCAL=1`; leave `AUXILIARY_ML_URL` empty to use the bundled child process.
- Do not change plan, disk, or environment variables during a code rollback unless the incident is specifically config-related.

### 3.4 Post-rollback verification (exact commands and expected outputs)

Run these in order. "Expected" is the last observed value; counts may legitimately grow if writes continued, but should not silently drop without explanation.

| # | Check | Command | Expected |
| --- | --- | --- | --- |
| 1 | Health | `curl -sS https://infraguard-twin.onrender.com/api/health` | `ok:true`, `env:"production"`, `rows_total` ≥ pre-flight (414 at last check), `persistent_disk_configured:false`, `durable_database_provider:"postgres_snapshot"` |
| 2 | Durable metadata | `curl -sS https://infraguard-twin.onrender.com/api/storage/durable` | `configured:true`, `history_count:10`, `last_snapshot.row_count:414`, `last_persist_error:null` |
| 3 | Bootstrap counts | `curl -sS "https://infraguard-twin.onrender.com/api/bootstrap?source_mode=ALL"` | `alerts.length:19`; `kpis.critical_count:10`, `warning_count:9`, `info_count:0`, `unacknowledged_count:18`, `acknowledged_count:1`, `escalated_count:18`, `acknowledged_pct:5.3`, `avg_response_seconds:184`; `sync_manifest.db_summary` telemetry 357, alerts 19, acknowledgments 1, notifications 37 (total 414) |
| 4 | SSE connect | `curl -sS -N -m 4 https://infraguard-twin.onrender.com/api/stream \| head -3` | `event: connected` then `data: {"ok":true,...}` |
| 5 | One suite | `npm run test:platform` or `npm run test:mesh` | 8/8 or 7/7, 0 fail. Also run `python3 -m pytest tests/test_ml_onnx.py tests/test_infraguard_e2e.py -q` → 6 passed + 5 passed |
| 6 | Build/lint on the rollback target | `npm run lint && npm run build` | lint exit 0; build `✓ built` |
| 7 | Admin route liveness | `curl -sS -o /dev/null -w "%{http_code}\n" https://infraguard-twin.onrender.com/api/admin/status` | `401` unauthenticated (not `404`); expect `403` for a non-admin |
| 8 | 12-route smoke | see §7 | all expected codes as listed |

**Ack link:** the plan requires an ack-link check. It was **not** run in this verification because it needs a real signed link/alert and would dispatch mail. To check safely: inspect `/api/notifications/logs` for an existing ack link pattern and request a link with an invalid/missing token, expecting `400`/`401`/`404` rather than a send. Only open a real link during a controlled test with no external recipients.

**Data caveat:** a code rollback does not undo data corruption. If rows were written badly, use §6; if rows are merely stale, a rollback plus a fresh snapshot may be enough.

---

## 4. Feature-flag kill switch (target <60 seconds)

### 4.1 Mechanism

`PUT /api/admin/flags` with an authenticated **ADMIN** session and a JSON body of the form `{"flags": {"<flag>": <boolean>, ...}}`. Flags are hot-reloadable, audited as `flags.update`, and take effect without a restart. The endpoint returns the full flag list. Unauthenticated → `401`; non-admin → `403`; non-boolean or invalid values → `400`.

Example (replace the cookie/session with your ADMIN session; do not paste real secrets into shell history or chat):

```bash
curl -sS -X PUT https://infraguard-twin.onrender.com/api/admin/flags \
  -H 'Content-Type: application/json' \
  -H 'Cookie: ig_session=<ADMIN_SESSION_TOKEN>' \
  -d '{"flags":{"elephant_goldfish_ml":false,"multi_node_failover":false,"multi_llm_router":false}}'
```

Verify:

```bash
curl -sS https://infraguard-twin.onrender.com/api/admin/status -H 'Cookie: ig_session=<ADMIN_SESSION_TOKEN>'
curl -sS -X POST https://infraguard-twin.onrender.com/api/ml/sync-stream \
  -H 'Content-Type: application/json' -H 'Cookie: ig_session=<ADMIN_SESSION_TOKEN>' \
  -d '{"readings":[{"sensor_id":"SEN-01","raw_value":25}]}'
```

Expected: `/api/admin/status` shows the new flags; with `elephant_goldfish_ml:false` the sync-stream call returns `503` with `elephant_goldfish_ml is disabled`. The platform test "Phase 1: feature flags toggle live without restart and are audited" covers this locally; the live toggle was not exercised with credentials.

### 4.2 Deterministic fallback per flag

| Flag | Default | Fallback when disabled |
| --- | --- | --- |
| `vault_rbac` | true | **Deny `/api/admin/*`**; existing single-user behavior for read-only views. This is a lockdown, not an access bypass — do not flip it expecting to regain admin access. |
| `multi_llm_router` | true | Deterministic rule engine (no LLM call). |
| `multi_node_failover` | true | Single-node ingestion; stale epochs return `409`. |
| `elephant_goldfish_ml` | true | Statistical thresholds + ST residual heuristics; `POST /api/ml/sync-stream` returns `503` while disabled. |
| `real_data_aux_models` (DB flag, not in the plan table) | false | Auxiliary inference unavailable / fail-closed — no guessed data. The admin proxy and `/api/admin/auxiliary-ml/status` remain admin-only. |

**UI:** the admin console is being implemented and is **not verified** (P1-4 In progress). Until a verifier confirms it, use the API for any production kill switch. Do not rely on the unverified UI to disable a safety-critical flag.

**Order for a cautious rollback:** disable `elephant_goldfish_ml` first (removes model-dependent behavior), then `multi_node_failover` if mesh behavior is suspect, then `multi_llm_router` if LLM output is suspect. Leave `vault_rbac` on unless you intend to deny admin access; re-enable flags one at a time and re-run the affected suite/health check after each change.

---

## 5. Durable data model and recovery

### 5.1 What `/api/storage/durable` exposes — and does not

Exposed (live values at last check):

```json
{"configured":true,"history_count":10,
 "last_snapshot":{"hash":"020a57dba0d624277e8e23d822660da49d55dfeabab366a0e29fbc4cdb91556f",
 "row_count":414,"created_at":"2026-12-16T16:59:16.409Z"},
 "last_persist_error":null}
```

- `configured` — whether `DATABASE_URL` produced a Postgres pool.
- `history_count` — snapshots retained (pruned to the newest 10).
- `last_snapshot.hash` — SHA-256 of the JSON payload, not a per-row checksum.
- `last_snapshot.row_count` — sum of `telemetry_readings` + `alerts` + `acknowledgments` + `notification_logs` (414 = 357 + 19 + 1 + 37 at last check).
- `last_snapshot.created_at` — persist time.
- `last_persist_error` — null on success; an error string means the last write failed.

It does **not** expose row data, a download URL, per-row integrity, or the ability to restore a specific older snapshot by ID. For that, query Neon directly (§6.3).

### 5.2 Neon snapshot/hydration mechanics

- `server/durableSnapshot.ts`: if `DATABASE_URL` is set, a `pg` Pool (max 2, SSL) is created; otherwise there is no durable layer.
- `infraguard_sqlite_snapshots`: `snapshot_id` (the current snapshot is `1`), `payload JSONB` (all tables), `row_count`, `updated_at`. Upserted on every persist.
- `infraguard_snapshot_history`: append-only `history_id`, `snapshot_hash`, `payload JSONB`, `row_count`, `created_at`; pruned to the newest 10.
- **Persist:** read every local table, count the four main tables, SHA-256 the JSON, upsert snapshot `1`, append history, prune to 10, clear/set `lastPersistError`.
- **Hydration (on boot):** read snapshot `1`; for every local table present in the snapshot and non-empty, `INSERT OR REPLACE` each row inside one transaction; skip tables not present locally and empty arrays. Return `restored` and the resulting local row count.
- **Important semantics:** hydration is an **upsert, not a wipe**. Rows that exist locally but are absent from the snapshot remain. For a clean restore, start with an empty/moved-aside local database so hydration can rebuild it. Schema drift (tables/columns missing locally) causes those snapshot tables to be skipped.

### 5.3 Safe procedure if a bad deploy corrupts rows

1. **Stop writes.** Stop/scale to zero the Render service (or block ingress) so the app does not persist another snapshot containing corruption. Note the time. On the free tier the service may spin down automatically.
2. **Take a fresh export before touching anything** (see §2, step 2): copy `data/infraguard.db` if accessible; export `infraguard_sqlite_snapshots` payload for `snapshot_id=1` and the last 10 history rows. Keep the corrupt DB file for forensics; do not delete it.
3. **Choose the last good snapshot.** Compare `history_count`/`last_snapshot` and the history rows (`snapshot_hash`, `row_count`, `created_at`). Pick the newest entry before the bad deploy with the expected row count (414 at last check; a legitimate increase is possible if writes were valid). Retention is 10 snapshots, so older incidents may already be pruned.
4. **Restore.**
   - Preferred: with the service stopped, move the corrupt local DB aside, e.g. `mv data/infraguard.db data/infraguard.db.corrupt-<timestamp>`, then restart with `DATABASE_URL` set so hydration reads snapshot `1` on boot. If the current snapshot `1` is the bad one, first replace its payload/row_count with the chosen history entry (psql `UPDATE`/`INSERT`), then restart.
   - If you need an older snapshot than `1`, load that history payload into `infraguard_sqlite_snapshots` for `snapshot_id=1` (or temporarily point hydration at it via a controlled schema/payload swap), then restart.
   - Do not hand-edit production rows unless the supported path is unavailable; the app's hydrate path is the supported restore.
5. **Do not delete the database and do not drop Neon tables.** Deleting the DB destroys the only durable copy; dropping tables destroys snapshots. Preserve the corrupt DB and the failed snapshot for forensics.
6. **Verify:**

   ```bash
   curl -sS https://infraguard-twin.onrender.com/api/health
   curl -sS https://infraguard-twin.onrender.com/api/storage/durable
   curl -sS "https://infraguard-twin.onrender.com/api/bootstrap?source_mode=ALL"
   ```

   Expect `rows_total` equal to the restored snapshot's `row_count`, `last_snapshot.hash` equal to the restored hash, `last_persist_error:null`, and bootstrap counts matching the snapshot (357/19/1/37 at last check). Spot-check a known sensor reading and a known alert.

### 5.4 Free plan, persistent disk, and Neon

- **Render's free plan has no persistent disk.** `render.yaml` declares a 1 GB disk at `/var/data` and plan `starter`, but the live service is Free with no disk; `/api/health` reports `persistent_disk_configured:false`. Render disks require a paid Starter plan. Therefore SQLite on the container filesystem is ephemeral: a redeploy or idle spin-down can reset it.
- **Neon is the durable layer** when `DATABASE_URL` is configured: full-database JSONB snapshots plus a 10-entry history. It is coarse (whole DB), not row-level, and retention is 10 snapshots.
- If `DATABASE_URL` is unset, there is no durable layer at all. The repository file `data/infraguard.db` is a 414-row snapshot (verified counts: 357/19/1/37) and can serve as a baseline fallback, but it will not contain rows appended after that snapshot.
- Observed behavior after a spin-down: `/api/health` `uptime_seconds` around 5 and 414 rows, i.e. the process restarted and hydrated/loaded the snapshot. Cold starts and Neon free-tier suspension can add latency; allow time for the first request.

---

## 6. Rollback verification checklist

- [ ] Current good SHA and incident time recorded; bad commit identified by diff.
- [ ] Fresh export/snapshot taken **before** rollback or restore (health, durable, bootstrap, Neon payload/history, local DB copy).
- [ ] Target commit inspected (`git show --stat`, `git diff --stat`) and chosen deliberately.
- [ ] Revert (or authorized reset) committed; working tree clean; no unrelated changes included.
- [ ] `npm ci`, `npm run lint`, `npm run build` green.
- [ ] `npm run test:platform` 8/8 and `npm run test:mesh` 7/7 (or the affected suite) green; pytest 6/6 and 5/5 green.
- [ ] Deploy completed; Render deploy log shows the expected SHA/build; `/api/health` 200 with `ok:true`.
- [ ] `/api/storage/durable` shows `last_persist_error:null` and a plausible `last_snapshot.row_count`.
- [ ] `/api/bootstrap` counts match the pre-incident baseline or a documented delta.
- [ ] `/api/stream` returns `event: connected`.
- [ ] 12-route smoke (§7) passes expected codes; `/api/admin/status` returns 401 unauth / 403 non-admin.
- [ ] Flags are at the intended values (`/api/admin/status`) and any kill switch was re-evaluated.
- [ ] If data was restored: corrupt DB preserved, restored row count matches the chosen snapshot, spot-checks pass, no tables dropped.
- [ ] Post-incident note updated with the rollback SHA, data source, and any residual risk (no persistent disk, snapshot-only durability).

---

## 7. 12-route smoke (expected codes observed 2026-12-16)

| # | Request | Expected |
| --- | --- | --- |
| 1 | `GET /` | 200 HTML |
| 2 | `GET /api/health` | 200 JSON `ok:true` |
| 3 | `GET /api/bootstrap?source_mode=ALL` | 200 JSON with alerts/KPIs |
| 4 | `GET /api/stream` | 200 SSE, first event `connected` |
| 5 | `GET /api/storage/durable` | 200 JSON `configured:true` |
| 6 | `GET /api/alerts` | 200 JSON |
| 7 | `GET /api/telemetry` | 200 JSON |
| 8 | `GET /api/settings` | 200 JSON |
| 9 | `GET /api/mesh/status` (no auth) | 401 |
| 10 | `POST /api/telemetry/override` (no auth) | 401 |
| 11 | `POST /api/ml/sync-stream` (no auth) | 401 |
| 12 | `GET /api/admin/status` (no auth) | 401 (route exists; 404 would mean the build lacks it) |

```bash
for spec in "GET /" "GET /api/health" "GET /api/bootstrap?source_mode=ALL" "GET /api/stream" \
  "GET /api/storage/durable" "GET /api/alerts" "GET /api/telemetry" "GET /api/settings" \
  "GET /api/mesh/status" "POST /api/telemetry/override" "POST /api/ml/sync-stream" "GET /api/admin/status"; do
  m=${spec%% *}; p=${spec#* };
  printf "%-48s -> " "$spec";
  curl -sS -m 30 -o /dev/null -w "%{http_code}\n" -X "$m" "https://infraguard-twin.onrender.com$p";
done
```

---

## 8. Gotchas and operational notes

- **No build SHA endpoint.** `/api/health` has no commit field. Read the live SHA from the Render dashboard/deploy log; do not assume `61456ca` is live (it is unpushed).
- **`61456ca` is test-only.** Rolling it back changes no runtime behavior. A runtime rollback target should be a source-changing commit such as `434cede` or `ad38537`.
- **No tags.** Use SHAs and `git log`; there is no tagged "last good" to check out.
- **Revert vs reset.** Prefer `git revert` on shared history. Use `reset --hard` only when you own the branch and have no unpushed work; always `--force-with-lease`, never plain `--force` on shared history.
- **Code rollback is not data rollback.** A bad ingest or a bad migration can corrupt rows even after the code is correct; use §6.
- **Hydrate is an upsert.** It will not delete extra rows. For a clean restore, move the corrupt DB aside and let hydration rebuild from the snapshot.
- **Snapshot retention is 10.** Older bad states may no longer be available. Export before every risky deploy.
- **Free-plan ephemeral storage.** A redeploy/spin-down can reset SQLite. Neon snapshots restore the last persisted state, not every row since then. If zero data loss is mandatory, attach a paid disk or move the primary store to managed Postgres; the free-plan constraint is the reason P4-3 is Blocked.
- **`render.yaml` does not match the live service.** It declares `starter` + a 1 GB disk; the live service is Free with no disk. Use dashboard service settings and the free build/start commands in §3.3.
- **Stale branch reference.** `DEPLOY_FREE_SINGLE_SERVICE.md` names branch `real-data-integration`, but only `main` exists. Confirm the branch/settings in Render before deploying.
- **Do not paste secrets.** Use a secret manager or an short-lived admin session; avoid putting session tokens in shell history or tickets.
- **Free-tier cold starts.** The first request after a spin-down can take seconds (observed uptime ~5 s). Retry with a longer timeout before declaring a failure.
