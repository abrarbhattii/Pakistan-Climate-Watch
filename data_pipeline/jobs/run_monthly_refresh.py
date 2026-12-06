"""Monthly refresh for all portal variables."""

from __future__ import annotations

import os
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Optional

import duckdb
import pandas as pd

from data_pipeline.config.pipeline_settings import DATA_DIR
from data_pipeline.jobs.download_rainfall import download_rainfall
from data_pipeline.jobs.download_temperature import download_temperature
from data_pipeline.jobs.download_ndvi import download_ndvi
from data_pipeline.jobs.download_flood_sentinel1 import download_flood_sentinel1


REPO_ROOT = Path(__file__).resolve().parents[2]


def _max_date_from_parquet_dir(parquet_dir: Path) -> Optional[date]:
    if not parquet_dir.exists() or not parquet_dir.is_dir():
        return None
    if not any(parquet_dir.glob("*.parquet")):
        return None
    conn = duckdb.connect()
    query = f"SELECT MAX(CAST(date AS DATE)) AS max_date FROM read_parquet('{parquet_dir.as_posix()}/*.parquet')"
    result = conn.execute(query).fetchone()
    if not result or not result[0]:
        return None
    return result[0]


def _max_date_from_file(parquet_file: Path) -> Optional[date]:
    if not parquet_file.exists():
        return None
    df = pd.read_parquet(parquet_file, columns=["date"])
    if df.empty:
        return None
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    latest = df["date"].max()
    if pd.isna(latest):
        return None
    return latest.date()


def _resolve_start(latest: Optional[date], fallback_days: int = 45) -> date:
    if latest:
        return latest + timedelta(days=1)
    return date.today() - timedelta(days=fallback_days)


def _run_module(module_name: str, *args: str) -> None:
    """Run a Python module from the repository root."""
    subprocess.run([sys.executable, "-m", module_name, *args], check=True)


def main() -> None:
    os.chdir(REPO_ROOT)
    end_date = date.today() - timedelta(days=1)

    # Temperature (ERA5)
    temp_latest = _max_date_from_parquet_dir(
        DATA_DIR / "timeseries" / "temperature" / "district_daily"
    )
    temp_start = _resolve_start(temp_latest)
    print(f"Updating temperature: {temp_start} → {end_date}")
    download_temperature(
        start_date=temp_start.isoformat(),
        end_date=end_date.isoformat(),
        partition_by_year=True,
    )

    # Rainfall (CHIRPS)
    rain_latest = _max_date_from_parquet_dir(
        DATA_DIR / "timeseries" / "rainfall" / "chirps_district_daily"
    )
    rain_start = _resolve_start(rain_latest)
    print(f"Updating rainfall: {rain_start} → {end_date}")
    download_rainfall(
        start_date=rain_start.isoformat(),
        end_date=end_date.isoformat(),
        partition_by_year=True,
    )

    # NDVI (MODIS)
    ndvi_file = DATA_DIR / "timeseries" / "vegetation" / "ndvi_district_16day.parquet"
    ndvi_latest = _max_date_from_file(ndvi_file)
    ndvi_start = _resolve_start(ndvi_latest, fallback_days=120)
    print(f"Updating NDVI: {ndvi_start} → {end_date}")
    download_ndvi(ndvi_start.isoformat(), end_date.isoformat())

    # Flood (Sentinel-1)
    flood_extent_dir = DATA_DIR / "timeseries" / "flood" / "flood_extent"
    flood_latest = _max_date_from_parquet_dir(flood_extent_dir)
    flood_start = _resolve_start(flood_latest, fallback_days=60)
    print(f"Updating flood data: {flood_start} → {end_date}")
    download_flood_sentinel1(
        start_date=flood_start.isoformat(),
        end_date=end_date.isoformat(),
    )

    # Derived datasets
    print("Recomputing VCI...")
    _run_module(
        "backend.scripts.calculate_vci",
        "--input-file",
        str(DATA_DIR / "timeseries" / "vegetation" / "ndvi_district_16day.parquet"),
        "--output-dir",
        str(DATA_DIR / "timeseries" / "indices" / "vci"),
    )

    print("Recomputing SPI/SPEI indices...")
    _run_module("data_pipeline.jobs.run_compute_indices", "--data-dir", str(DATA_DIR))

    print("Recomputing ETCCDI indices (CDD, R20mm, GDD)...")
    _run_module("data_pipeline.jobs.run_compute_agri_indices", "--data-dir", str(DATA_DIR))

    print("Validating refreshed geospatial and time-series data...")
    _run_module(
        "data_pipeline.jobs.validate_refresh_outputs",
        "--data-dir",
        str(DATA_DIR),
    )

    print("✅ Monthly refresh completed.")


if __name__ == "__main__":
    main()
