#!/usr/bin/env python3
"""Live deployment verification for InfraGuard Bridge Digital Twin.

Standard library only (no pip installs). Checks the public deployment and
exits 0 only when every check passes.

Usage:
    python3 scripts/verify_live.py [--base-url URL]
"""

from __future__ import annotations

import argparse
import http.client
import json
import sys
from urllib import error, parse, request

DEFAULT_BASE_URL = "https://infraguard-twin.onrender.com"
JSON_TIMEOUT = 10.0
SSE_TIMEOUT = 8.0

RESULTS: list[tuple[str, bool, str]] = []


def record(name: str, passed: bool, detail: str) -> None:
    RESULTS.append((name, passed, detail))


def fetch_json(base_url: str, path: str, timeout: float = JSON_TIMEOUT):
    """Return (status, headers, body_bytes) or (None, {}, error_bytes)."""
    url = base_url.rstrip("/") + path
    req = request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "infraguard-live-verify/1"},
    )
    try:
        with request.urlopen(req, timeout=timeout) as response:
            return response.status, dict(response.headers), response.read()
    except error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()
    except Exception as exc:  # connection refused, timeout, DNS, etc.
        return None, {}, str(exc).encode("utf-8", "replace")


def parse_json(body: bytes):
    if not body:
        return None
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None


def check_health(base_url: str) -> None:
    status, _, body = fetch_json(base_url, "/api/health")
    data = parse_json(body)
    storage = (data or {}).get("storage") or {}
    durable = storage.get("durable_database_configured")
    ok = (
        status == 200
        and isinstance(data, dict)
        and data.get("ok") is True
        and durable is True
    )
    record(
        "GET /api/health -> ok and durable_database_configured",
        ok,
        f"status={status} ok={(data or {}).get('ok')} durable_database_configured={durable}",
    )


def check_bootstrap_matches_durable(base_url: str) -> None:
    boot_status, _, boot_body = fetch_json(base_url, "/api/bootstrap?source_mode=ALL")
    durable_status, _, durable_body = fetch_json(base_url, "/api/storage/durable")
    boot = parse_json(boot_body)
    durable = parse_json(durable_body)

    summary = ((boot or {}).get("sync_manifest") or {}).get("db_summary") or {}
    keys = ("telemetry_rows", "alerts_rows", "acknowledgments_rows", "notifications_rows")
    if summary:
        bootstrap_rows = sum(int(summary.get(key) or 0) for key in keys)
        source = "sync_manifest.db_summary"
    else:
        # Fallback for deployments without a sync manifest: sum the arrays the
        # bootstrap actually returns. This is reported explicitly so a mismatch
        # is never mistaken for a pass.
        arrays = ("readings", "history", "alerts", "acknowledgments", "notification_logs", "compliance_reports")
        bootstrap_rows = sum(len((boot or {}).get(key) or []) for key in arrays)
        source = "bootstrap arrays (no sync_manifest.db_summary)"

    last = (durable or {}).get("last_snapshot") or {}
    snapshot_rows = int(last.get("row_count") or 0)
    history_count = int((durable or {}).get("history_count") or 0)
    ok = (
        boot_status == 200
        and durable_status == 200
        and isinstance(boot, dict)
        and isinstance(durable, dict)
        and bootstrap_rows == snapshot_rows
        and history_count >= 1
    )
    detail = (
        f"bootstrap_rows({source})={bootstrap_rows} "
        f"last_snapshot.row_count={snapshot_rows} history_count={history_count} "
        f"statuses={boot_status}/{durable_status}"
    )
    if not summary:
        detail += " [WARNING: no sync_manifest.db_summary; array fallback used]"
    record("bootstrap row count == durable last_snapshot.row_count and history_count >= 1", ok, detail)


def check_calibrated_telemetry(base_url: str) -> None:
    status, _, body = fetch_json(base_url, "/api/telemetry?source_mode=CALIBRATED_SYNTH&limit=5")
    data = parse_json(body)
    latest = data.get("latest") if isinstance(data, dict) else None
    history = data.get("history") if isinstance(data, dict) else None
    ok = (
        status == 200
        and isinstance(data, dict)
        and isinstance(latest, list)
        and isinstance(history, list)
        and len(latest) + len(history) > 0
    )
    record(
        "GET /api/telemetry?source_mode=CALIBRATED_SYNTH returns calibrated rows",
        ok,
        f"status={status} latest={len(latest) if isinstance(latest, list) else 'n/a'} "
        f"history={len(history) if isinstance(history, list) else 'n/a'}"
        + (""
           if ok
           else " — empty on live; /api/ml/sync-stream has not been run (P3-3 partial)"),
    )


def check_sse_stream(base_url: str) -> None:
    parsed = parse.urlsplit(base_url)
    host = parsed.hostname or "infraguard-twin.onrender.com"
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    connector = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    status = None
    content_type = ""
    payload = b""
    error_text = ""
    conn = None
    try:
        conn = connector(host, port, timeout=SSE_TIMEOUT)
        conn.request(
            "GET",
            "/api/stream",
            headers={"Accept": "text/event-stream", "User-Agent": "infraguard-live-verify/1"},
        )
        response = conn.getresponse()
        status = response.status
        content_type = response.getheader("Content-Type") or ""
        read_chunk = getattr(response, "read1", None) or response.read
        try:
            payload = read_chunk(512) or b""
        except Exception as exc:  # noqa: BLE001
            if not payload:
                error_text = str(exc)
    except Exception as exc:  # noqa: BLE001 - report any stream failure as FAIL
        error_text = str(exc)
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass

    text = payload.decode("utf-8", "replace")
    ok = (
        status == 200
        and "text/event-stream" in content_type.lower()
        and ("event: connected" in text or "data:" in text)
    )
    detail = (
        f"status={status} content_type={content_type or 'n/a'} bytes={len(payload)}"
    )
    if error_text:
        detail += f" error={error_text}"
    record("GET /api/stream establishes an SSE stream", ok, detail)


def check_admin_mesh_requires_auth(base_url: str) -> None:
    # The task specifies /api/admin/mesh/status. That exact route does not
    # exist in this codebase (the protected mesh status route is /api/admin/mesh),
    # so a 404 falls back to the canonical route and says so in the output.
    status, _, body = fetch_json(base_url, "/api/admin/mesh/status")
    used = "/api/admin/mesh/status"
    if status == 404:
        status, _, _ = fetch_json(base_url, "/api/admin/mesh")
        used = "/api/admin/mesh (fallback: /api/admin/mesh/status not found)"
    ok = status == 401
    record(
        "unauthenticated GET admin mesh status -> 401",
        ok,
        f"{used} -> {status}" + ("" if status == 401 else " (expected 401)"),
    )


def check_alert_ack_rejects_bad_request(base_url: str) -> None:
    # The ack endpoint is intentionally callable without a bearer session (one-click
    # link / UI flow). What must never happen is acknowledging a non-existent alert.
    # A bogus id must therefore 404 and must never return 200.
    req = request.Request(
        base_url.rstrip("/") + "/api/alerts/acknowledge",
        data=json.dumps(
            {"alert_id": "VERIFY-LIVE-BOGUS", "acknowledged_by": "verify-live", "action_taken": "none"}
        ).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer not-a-real-token",
            "User-Agent": "infraguard-live-verify/1",
        },
        method="POST",
    )
    status = None
    body = b""
    error_text = ""
    try:
        with request.urlopen(req, timeout=JSON_TIMEOUT) as response:
            status = response.status
            body = response.read()
    except error.HTTPError as exc:
        status = exc.code
        body = exc.read()
    except Exception as exc:  # noqa: BLE001
        error_text = str(exc)

    ok = status in (400, 404) and b"\"alert_id\"" not in body[:200].lower()
    detail = f"POST /api/alerts/acknowledge with bogus alert id -> {status}"
    if body:
        detail += f" body={body[:200].decode('utf-8', 'replace')!r}"
    if error_text:
        detail += f" error={error_text}"
    if not ok:
        detail += " [expected 400/404 and no acknowledgement]"
    record("POST /api/alerts/acknowledge rejects bogus alert (no ack)", ok, detail)
    if status == 200:
        print("  WARNING: acknowledgement endpoint returned 200 for a bogus alert id")


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify the live InfraGuard deployment.")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help="base URL of the deployment")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    print(f"InfraGuard live verification: {base_url}")
    print("=" * 78)

    check_health(base_url)
    check_bootstrap_matches_durable(base_url)
    check_calibrated_telemetry(base_url)
    check_sse_stream(base_url)
    check_admin_mesh_requires_auth(base_url)
    check_alert_ack_rejects_bad_request(base_url)

    print("-" * 78)
    for name, passed, detail in RESULTS:
        print(f"[{'PASS' if passed else 'FAIL'}] {name}")
        print(f"       {detail}")

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    failed = [(name, detail) for name, ok, detail in RESULTS if not ok]
    print("-" * 78)
    print(f"Summary: {passed}/{len(RESULTS)} checks passed")

    if failed:
        print("Failing checks:")
        for name, detail in failed:
            print(f"  - {name}: {detail}")
        return 1

    print("All live checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())