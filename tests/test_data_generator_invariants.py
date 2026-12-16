"""Phase 3 data-generator invariants.

These guard the calibrated dataset contract used by training and by the
CALIBRATED_SYNTH source mode: row count, sensor schema, label coverage, and
the guarantee that training data never contains SIMULATION/DEMO rows.
"""
from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pyarrow.compute as pc
import pyarrow.parquet as pq
import pytest

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA = (
    ROOT.parent.parent
    / "infraguard_ml"
    / "data"
    / "processed"
    / "infraguard_verified_synth.parquet"
)
PARQUET = Path(os.environ.get("INFRA_GUARD_DATA", str(DEFAULT_DATA)))

SENSOR_COLUMNS = [
    "temp_c",
    "humidity_rh",
    "rain_moisture",
    "accel_x",
    "accel_y",
    "accel_z",
    "cable_tension_kn",
    "expansion_mm",
    "pier_tilt_arcsec",
]
REQUIRED_COLUMNS = SENSOR_COLUMNS + [
    "traffic_load",
    "rain_rate_mm_hr",
    "gateway_heartbeat",
    "mesh_epoch",
    "fault_label",
    "stream_source",
    "is_simulated",
    "bridge_id",
    "timestamp_ms",
]


@pytest.fixture(scope="module")
def table():
    if not PARQUET.exists():
        pytest.fail(f"calibrated dataset not found: {PARQUET}")
    return pq.read_table(PARQUET)


def test_dataset_size_and_schema(table):
    assert table.num_rows == 500_000
    missing = [column for column in REQUIRED_COLUMNS if column not in table.column_names]
    assert missing == []


def test_every_row_is_calibrated_synthetic(table):
    sources = set(pc.unique(table["stream_source"]).to_pylist())
    simulated = set(pc.unique(table["is_simulated"]).to_pylist())
    assert sources == {"CALIBRATED_SYNTH"}
    assert simulated == {0}


def test_all_six_labels_are_present(table):
    counts = {
        int(row["values"]): int(row["counts"])
        for row in pc.value_counts(table["fault_label"]).to_pylist()
    }
    assert set(counts) == set(range(6))
    assert counts[0] > counts[3], "NORMAL should be the majority class"
    assert min(counts.values()) > 10_000, "every class needs enough rows to train"


def test_sensor_columns_are_complete_and_finite(table):
    for column in SENSOR_COLUMNS + ["traffic_load", "rain_rate_mm_hr"]:
        values = table[column].combine_chunks().to_numpy(zero_copy_only=False)
        assert not np.isnan(values).any(), f"{column} contains NaN"
        assert not np.isinf(values).any(), f"{column} contains infinity"
        assert np.abs(values).max() < 1e6, f"{column} has an implausible magnitude"


def test_derived_columns_are_sane(table):
    assert set(pc.unique(table["gateway_heartbeat"]).to_pylist()) <= {0, 1}
    assert pc.min(table["mesh_epoch"]).as_py() >= 0
    assert pc.max(table["mesh_epoch"]).as_py() <= 1000
    assert pc.min(table["rain_rate_mm_hr"]).as_py() >= 0
    assert pc.min(table["traffic_load"]).as_py() > 0
    assert pc.max(table["timestamp_ms"]).as_py() > pc.min(table["timestamp_ms"]).as_py()