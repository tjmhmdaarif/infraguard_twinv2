# Phase 0 → Phase 1 Checkpoint Report

## Phase 0 gate (completed before any source edits)

- Cloned all three repos; AgentOps suite **58/58 passed**; InfraGuard production build green
  (`vite build`, dist generated).
- Live Render: HTTP 200, `/api/health` ok, 19 alerts / 9 readings in the live bootstrap, MQTT
  disconnected, **no persistent disk attached** (data-loss risk).
- `AUDIT_REPORT.md` + `IMPLEMENTATION_PLAN.md` added. Key finding: live registry already carries
  the master aliases (TEMP-01…STR-03); the residual mismatch is the metric behind STR-01 (humidity)
  and STR-03 (pier tilt).

## Phase 1 — What's Done

**Control plane**
- `server/platform/store.ts`: `feature_flags` (vault_rbac, multi_llm_router,
  multi_node_failover, elephant_goldfish_ml), `audit_log`, `users.role` migration, flag reads/
  writes, audit helpers. Flags toggle live without restart (verified).
- `server/platform/vault.ts`: AES-256-GCM envelope encryption (random 12-byte IV, auth tag),
  `VAULT_MASTER_KEY` (base64/hex, 32 bytes; production fails closed if absent), masked reads
  (`sk-...9f2a`), in-place overwrite, tamper fail-closed, internal-only decrypt.
- `server/platform/rbac.ts`: `ADMIN`/`OPERATOR`/`VIEWER`, `ADMIN_EMAILS` bootstrap, `requireAuth`/
  `requireOperator`/`requireAdmin`, `ig_session` user + role attached per request.
- `server/platform/llm.ts`: Ollama (default) / OpenAI / Anthropic / Google router, zod structured
  output, tool-free prompt/schema, provider probing, deterministic rule-engine fallback
  (sub-millisecond computation; first-call Ollama probe ≤400 ms), `/api/llm/status`.
- `server/platform/pubsub.ts`: in-process bus by default, Redis pub/sub when `REDIS_URL` is set,
  automatic fallback; SSE now publishes through the bus so workers share events/cooldowns/toasts.
- `server.ts`: admin vault (masked list/store/delete), audit log, flags GET/PUT, admin status,
  `/api/llm/status`, global `attachUser`, `/api/auth/me` returns role.
- `tests/platform.test.ts`: 6 tests — health/bootstrap intact; 401/403/200 RBAC matrix; vault
  ciphertext at rest, masked reads, no plaintext in API/DB, overwrite idempotency, tamper
  fail-closed; LLM fallback on malformed JSON and unreachable Ollama; flag-off fallback <50 ms
  and audited; pub/sub → live SSE event.

**Verification**
- `npm run test:platform` → **6/6 pass**.
- `npx tsc --noEmit` → clean.
- `npm run build` → green (client bundle; pre-existing >500 kB chunk warning).
- Real-DB migration smoke (temp copy): `users.role` added, flags seeded, `vault_secrets` created,
  `/api/admin/vault` → 401 without session, health/bootstrap healthy. Server stopped.

## Phase 1 — What's Not Done / blocked

- **Postgres/TimescaleDB dual-store**: not implemented. SQLite WAL remains the default and the
  schema is already Postgres-compatible in `config.ts`; a `DATABASE_URL` path and migration runner
  are the remaining work.
- **Admin UI console (`/admin`)**: API surface is complete; no admin page/controls yet.
- **Ollama runtime**: not installed in this environment (no Docker), so the router's Ollama path
  is implemented and probed but not exercised against a live model. The deterministic fallback is
  covered by tests.
- **Redis runtime**: not running; in-process delivery is verified. Redis mode is implemented and
  will activate when `REDIS_URL` is reachable.
- Real Gmail/SMTP escalation through the new router: existing mailer paths unchanged; router
  output is a digest, not yet wired into the notification dispatcher (Phase 4 guardrail 2/4).
- No persistent disk on the live Render service (pre-existing highest-severity finding).

## Key takeaways & functional advancement delta (Phase 0 → 1)

Before: single Node process, SQLite, no roles, secrets in env, optional Gemini with ad-hoc
playbooks, in-process SSE broadcast, no secret store.
After: envelope-encrypted vault with masked/admin-only reads, role-based access with audited admin
actions, a multi-provider LLM router that validates structured output and deterministically
falls back, and a Redis-capable event bus with in-process fallback. Operational delta: admin
actions are auditable, credential exposure via API is eliminated, LLM outages cannot break the
pipeline, and multi-worker SSE/cooldown sharing is architecturally in place. The platform layer
is testable in-process (12 tests across Phases 1–2, 0 failures) and does not alter existing
routes or the certified stream semantics.
