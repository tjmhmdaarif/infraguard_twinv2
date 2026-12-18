#!/usr/bin/env python3
"""Load the 500k+ verified calibrated readings into SQLite as the single source of truth.

Reads `data/processed/infraguard_verified_synth.parquet` (500,000 rows, one row per
timestamp with all 9 sensor channels) and melts it into `telemetry_readings`
(one row per sensor channel), mirroring `server/config.ts` SENSOR_REGISTRY for
zone_id / metric_name / unit. Idempotent: deletes prior CALIBRATED_SYNTH rows
before loading so re-runs are safe.

Usage:
    python scripts/load_verified_readings.py
"""
from __future__ import annotations

import sqlite3
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
PARQUET = ROOT / "data" / "processed" / "infraguard_verified_synth.parquet"
DB = ROOT / "data" / "infraguard.db"
BATCH = 20_000

# Mirror of server/config.ts SENSOR_REGISTRY (sensor_id -> zone/metric/unit).
SENSORS = [
    ("SEN-01", "Z1-DECK-NORTH", "temperature",  "°C"),
    ("SEN-02", "Z1-DECK-NORTH", "humidity",     "% RH"),
    ("SEN-03", "Z2-DRAINAGE",   "rain_moisture","% Wet"),
    ("SEN-04", "Z3-MIDSPAN",    "accel_x",      "m/s²"),
    ("SEN-05", "Z3-MIDSPAN",    "accel_y",      "m/s²"),
    ("SEN-06", "Z3-MIDSPAN",    "accel_z",      "m/s²"),
    ("SEN-07", "Z4-PYLON-WEST", "cable_tension","kN"),
    ("SEN-08", "Z5-ABUTMENT-EAST","expansion_disp","mm"),
    ("SEN-09", "Z6-PIER-SOUTH", "pier_tilt",    "deg"),
]
SENSOR_COLUMNS = {
    "SEN-01": "temp_c",
    "SEN-02": "humidity_rh",
    "SEN-03": "rain_moisture",
    "SEN-04": "accel_x",
    "SEN-05": "accel_y",
    "SEN-06": "accel_z",
    "SEN-07": "cable_tension_kn",
    "SEN-08": "expansion_mm",
    "SEN-09": "pier_tilt_arcsec",
}

# Mirror of server/db.ts ensureCalibratedSynthSchema(): extend the telemetry_readings
# CHECK constraint to allow CALIBRATED_SYNTH and add the is_simulated marker column.
# SQLite cannot ALTER a CHECK constraint, so we rebuild the table in place.
def migrate_schema(cur: sqlite3.Cursor) -> None:
    row = cur.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='telemetry_readings'"
    ).fetchone()
    sql = row[0] if row else ""
    needs_rebuild = bool(sql and "CALIBRATED_SYNTH" not in sql)
    cols = {r[1] for r in cur.execute("PRAGMA table_info(telemetry_readings)").fetchall()}
    needs_sim = "is_simulated" not in cols
    if not needs_rebuild and not needs_sim:
        return
    cur.execute("PRAGMA foreign_keys = OFF")
    try:
        if needs_rebuild:
            cur.executescript(
                """
                CREATE TABLE telemetry_readings_new (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  timestamp TEXT NOT NULL,
                  source_mode TEXT NOT NULL CHECK (source_mode IN ('HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO')),
                  bridge_id TEXT NOT NULL,
                  zone_id TEXT NOT NULL,
                  sensor_id TEXT NOT NULL,
                  metric_name TEXT NOT NULL,
                  raw_value REAL NOT NULL,
                  calibrated_value REAL NOT NULL,
                  unit TEXT NOT NULL,
                  health_score REAL NOT NULL,
                  status TEXT NOT NULL CHECK (status IN ('NORMAL', 'WARNING', 'CRITICAL', 'STALE')),
                  is_simulated INTEGER NOT NULL DEFAULT 0
                );
                INSERT INTO telemetry_readings_new (id, timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name, raw_value, calibrated_value, unit, health_score, status)
                SELECT id, timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name, raw_value, calibrated_value, unit, health_score, status FROM telemetry_readings;
                DROP TABLE telemetry_readings;
                ALTER TABLE telemetry_readings_new RENAME TO telemetry_readings;
                CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry_readings (timestamp DESC, source_mode);
                CREATE INDEX IF NOT EXISTS idx_telemetry_sensor ON telemetry_readings (sensor_id, timestamp DESC);
                """
            )
            # Rebuilt table already carries is_simulated; nothing left to add.
            needs_sim = False
        if needs_sim:
            cur.execute(
                "ALTER TABLE telemetry_readings ADD COLUMN is_simulated INTEGER NOT NULL DEFAULT 0"
            )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS idx_telemetry_bridge_sensor_ts "
            "ON telemetry_readings(bridge_id, source_mode, sensor_id, timestamp)"
        )
    finally:
        cur.execute("PRAGMA foreign_keys = ON")

BASE_TS = datetime(2026, 1, 1, tzinfo=timezone.utc)


def status_for(fault_label: int) -> str:
    return "NORMAL" if fault_label == 0 else "WARNING"


def health_for(fault_label: int) -> int:
    return 100 if fault_label == 0 else 70


def melt_rows(df: pd.DataFrame):
    """Yield telemetry_readings tuples from the verified parquet frame."""
    for _, row in df.iterrows():
        stamp = (BASE_TS + timedelta(milliseconds=int(row["timestamp_ms"]))).isoformat()
        bridge = str(row["bridge_id"])
        fault = int(row["fault_label"])
        for sensor_id, zone_id, metric_name, unit in SENSORS:
            col = SENSOR_COLUMNS[sensor_id]
            value = float(row[col])
            yield (
                stamp,
                "CALIBRATED_SYNTH",
                bridge,
                zone_id,
                sensor_id,
                metric_name,
                value,
                value,  # calibrated_value: already calibrated synthetic
                unit,
                health_for(fault),
                status_for(fault),
            )


def main() -> None:
    if not PARQUET.is_file():
        sys.exit(f"parquet not found: {PARQUET}")

    print(f"loading {PARQUET} ...")
    df = pd.read_parquet(PARQUET)
    print(f"parquet rows: {len(df):,}  columns: {list(df.columns)}")
    print(f"bridge_id: {df['bridge_id'].unique().tolist()}")
    print(f"stream_source: {df['stream_source'].value_counts().to_dict()}")
    print(f"is_simulated: {df['is_simulated'].value_counts().to_dict()}")

    con = sqlite3.connect(DB)
    cur = con.cursor()
    migrate_schema(cur)
    con.commit()

    # Idempotent: clear prior verified-synthetic load.
    cur.execute("DELETE FROM telemetry_readings WHERE source_mode = 'CALIBRATED_SYNTH'")
    con.commit()
    print("cleared prior CALIBRATED_SYNTH readings")

    # Ensure index exists for dashboard per-bridge/per-sensor reads.
    cur.execute(
        "CREATE INDEX IF NOT EXISTS idx_telemetry_bridge_sensor_ts "
        "ON telemetry_readings(bridge_id, source_mode, sensor_id, timestamp)"
    )
    con.commit()

    inserted = 0
    batch: list = []
    for rec in melt_rows(df):
        batch.append(rec)
        if len(batch) >= BATCH:
            cur.executemany(
                """INSERT INTO telemetry_readings
                   (timestamp, source_mode, bridge_id, zone_id, sensor_id,
                    metric_name, raw_value, calibrated_value, unit,
                    health_score, status)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                batch,
            )
            con.commit()
            inserted += len(batch)
            batch = []
            print(f"  inserted {inserted:,} ...", flush=True)
    if batch:
        cur.executemany(
            """INSERT INTO telemetry_readings
               (timestamp, source_mode, bridge_id, zone_id, sensor_id,
                metric_name, raw_value, calibrated_value, unit,
                health_score, status)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            batch,
        )
        con.commit()
        inserted += len(batch)

    # Final counts / verification.
    total = cur.execute("SELECT COUNT(*) FROM telemetry_readings").fetchone()[0]
    synth = cur.execute(
        "SELECT COUNT(*) FROM telemetry_readings WHERE source_mode='CALIBRATED_SYNTH'"
    ).fetchone()[0]
    by_bridge = cur.execute(
        "SELECT bridge_id, COUNT(*) FROM telemetry_readings GROUP BY bridge_id"
    ).fetchall()
    by_status = cur.execute(
        "SELECT status, COUNT(*) FROM telemetry_readings GROUP BY status"
    ).fetchall()

    con.close()

    print("\n=== LOAD COMPLETE ===")
    print(f"parquet source rows: {len(df):,}")
    print(f"telemetry_readings total: {total:,}")
    print(f"telemetry_readings CALIBRATED_SYNTH: {synth:,}")
    print("by bridge:", by_bridge)
    print("by status:", by_status)
    expected = len(df) * len(SENSORS)
    print(f"expected melted rows ({len(df):,} x {len(SENSORS)} sensors): {expected:,}")
    assert synth == expected, f"row mismatch: {synth} != {expected}"
    print("VERIFIED: DB row count matches parquet x sensors")


if __name__ == "__main__":
    main()
