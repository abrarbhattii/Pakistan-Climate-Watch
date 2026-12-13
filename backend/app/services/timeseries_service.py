"""Shared helpers for loading climate time-series data.

Preference order:
- Use local Parquet-derived datasets when available (authoritative for indices like VCI).
- Fall back to live Google Earth Engine (GEE) when Parquet is missing/unavailable.
"""

from __future__ import annotations

import logging
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, Optional, Tuple, cast

import pandas as pd

from app.config import settings  # pylint: disable=import-error
from app.data.duckdb_client import db_client  # pylint: disable=import-error
from app.data.parquet_reader import get_parquet_file  # pylint: disable=import-error
from app.services.gee_client import get_gee_client  # pylint: disable=import-error

logger = logging.getLogger(__name__)

EMPTY_SNAPSHOT = pd.DataFrame(columns=["district_id", "date", "value"])
EMPTY_TIMESERIES = pd.DataFrame(columns=["date", "value"])
TEMPERATURE_PARQUET_RELATIVE = "timeseries/temperature/district_daily.parquet"
TEMPERATURE_PARQUET_DIR_RELATIVE = "timeseries/temperature/district_daily"
RAINFALL_PARQUET_RELATIVE = "timeseries/rainfall/chirps_district_daily.parquet"
RAINFALL_PARQUET_DIR_RELATIVE = "timeseries/rainfall/chirps_district_daily"
VEGETATION_PARQUET_RELATIVE = "timeseries/vegetation/ndvi_district_16day.parquet"
VCI_PARQUET_DIR_RELATIVE = "timeseries/indices/vci"
FLOOD_EXTENT_PARQUET_DIR_RELATIVE = "timeseries/flood/flood_extent"
FLOOD_FREQUENCY_PARQUET_DIR_RELATIVE = "timeseries/flood/flood_water_frequency"
SPI_PARQUET_GLOB_RELATIVE = "timeseries/indices/spi"
SPEI_PARQUET_GLOB_RELATIVE = "timeseries/indices/spei"
ETCCDI_PARQUET_GLOB_RELATIVE = "timeseries/indices/etccdi"

INDEX_VARIABLE_IDS = {"spi3", "spi6", "spi12", "spei6", "cdd", "r20mm", "gdd"}

SNAPSHOT_PARQUET_SOURCES: Dict[str, Dict[str, str]] = {
    "temp_mean": {
        "path": TEMPERATURE_PARQUET_DIR_RELATIVE,
        "file": TEMPERATURE_PARQUET_RELATIVE,
        "column": "temp_mean",
    },
    "temp_min": {
        "path": TEMPERATURE_PARQUET_DIR_RELATIVE,
        "file": TEMPERATURE_PARQUET_RELATIVE,
        "column": "temp_min",
    },
    "temp_max": {
        "path": TEMPERATURE_PARQUET_DIR_RELATIVE,
        "file": TEMPERATURE_PARQUET_RELATIVE,
        "column": "temp_max",
    },
    "precipitation": {
        "path": RAINFALL_PARQUET_DIR_RELATIVE,
        "file": RAINFALL_PARQUET_RELATIVE,
        "column": "rainfall_mm",
    },
    "relative_humidity": {
        "path": "timeseries/humidity/district_daily",
        "column": "relative_humidity",
    },
    "dewpoint_temp": {
        "path": "timeseries/humidity/district_daily",
        "column": "dewpoint_temp",
    },
    "ndvi": {
        "path": VEGETATION_PARQUET_RELATIVE,
        "file": VEGETATION_PARQUET_RELATIVE,
        "column": "ndvi",
    },
    "vci": {
        "path": VCI_PARQUET_DIR_RELATIVE,
        "column": "vci",
    },
    "spi3": {
        "path": "timeseries/indices/spi/spi3_monthly_*.parquet",
        "column": "spi3",
    },
    "spi6": {
        "path": "timeseries/indices/spi/spi6_monthly_*.parquet",
        "column": "spi6",
    },
    "spi12": {
        "path": "timeseries/indices/spi/spi12_monthly_*.parquet",
        "column": "spi12",
    },
    "spei6": {
        "path": "timeseries/indices/spei/spei6_monthly_*.parquet",
        "column": "spei6",
    },
    "cdd": {
        "path": "timeseries/indices/etccdi/cdd_yearly_*.parquet",
        "column": "cdd",
    },
    "r20mm": {
        "path": "timeseries/indices/etccdi/r20mm_yearly_*.parquet",
        "column": "r20mm",
    },
    "gdd": {
        "path": "timeseries/indices/etccdi/gdd_yearly_*.parquet",
        "column": "gdd",
    },
    "flood_extent": {
        "path": "timeseries/flood/flood_extent",
        "column": "flood_extent_km2",
    },
    "flood_water_frequency": {
        "path": "timeseries/flood/flood_water_frequency",
        "column": "flood_water_frequency_pct",
    },
}

# Simple in-memory cache (per process). Keeps API responsive and reduces GEE calls.
_TS_CACHE: Dict[
    Tuple[str, str, Optional[str], Optional[str], Optional[str]],
    Tuple[datetime, pd.DataFrame],
] = {}


def _cache_get(
    key: Tuple[str, str, Optional[str], Optional[str], Optional[str]]
) -> Optional[pd.DataFrame]:
    ttl_seconds = max(0, int(getattr(settings, "cache_ttl", 0) or 0))
    if ttl_seconds <= 0:
        return None
    cached = _TS_CACHE.get(key)
    if not cached:
        return None
    cached_at, df = cached
    if (datetime.utcnow() - cached_at).total_seconds() > ttl_seconds:
        _TS_CACHE.pop(key, None)
        return None
    return df.copy()


def _cache_set(
    key: Tuple[str, str, Optional[str], Optional[str], Optional[str]],
    df: pd.DataFrame,
) -> None:
    ttl_seconds = max(0, int(getattr(settings, "cache_ttl", 0) or 0))
    if ttl_seconds <= 0:
        return
    # Never cache empties: empty results can be transient (auth/quota/bugs).
    if df is None or df.empty:
        return
    _TS_CACHE[key] = (datetime.utcnow(), df.copy())


def _parquet_timeseries(
    district_id: str,
    variable_id: str,
    start_date: Optional[date],
    end_date: Optional[date],
) -> Optional[pd.DataFrame]:
    """Load time series from local Parquet (if present).

    Parquet sources:
    - Temperature (ERA5) daily: timeseries/temperature/district_daily.parquet
    - Rainfall (CHIRPS) daily:  timeseries/rainfall/chirps_district_daily.parquet
    - NDVI (pipeline) 16-day: timeseries/vegetation/ndvi_district_16day.parquet
    - VCI (pipeline) 16-day: timeseries/indices/vci/*.parquet (preferred)

    Notes:
    - Temperature/rainfall parquets in this repo use *legacy numeric district_id* (e.g. 40308).
    - Vegetation parquet may use local or legacy IDs depending on how it was built.
    """
    parquet: Optional[Path] = None
    column: Optional[str] = None
    where: list[str] = []
    params: list[object] = []

    if variable_id in ("temp_mean", "temp_min", "temp_max"):
        # Prefer partitioned-by-year dataset if present.
        parquet_dir = settings.data_dir / TEMPERATURE_PARQUET_DIR_RELATIVE
        parquet = (
            parquet_dir
            if parquet_dir.exists() and parquet_dir.is_dir()
            else get_parquet_file(TEMPERATURE_PARQUET_RELATIVE, optional=True)
        )
        if parquet is None:
            return None
        column = variable_id
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
    elif variable_id == "precipitation":
        parquet_dir = settings.data_dir / RAINFALL_PARQUET_DIR_RELATIVE
        parquet = (
            parquet_dir
            if parquet_dir.exists() and parquet_dir.is_dir()
            else get_parquet_file(RAINFALL_PARQUET_RELATIVE, optional=True)
        )
        if parquet is None:
            return None
        column = "rainfall_mm"
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
    elif variable_id in ("relative_humidity", "dewpoint_temp"):
        humidity_dir = settings.data_dir / "timeseries/humidity/district_daily"
        if not humidity_dir.exists() or not humidity_dir.is_dir():
            return None
        if not any(humidity_dir.glob("*.parquet")):
            return None
        parquet = humidity_dir
        column = variable_id
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
    elif variable_id == "flood_extent":
        parquet_dir = settings.data_dir / FLOOD_EXTENT_PARQUET_DIR_RELATIVE
        if not parquet_dir.exists() or not parquet_dir.is_dir():
            return None
        if not any(parquet_dir.glob("*.parquet")):
            return None
        parquet = parquet_dir
        column = "flood_extent_km2"
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
    elif variable_id == "flood_water_frequency":
        parquet_dir = settings.data_dir / FLOOD_FREQUENCY_PARQUET_DIR_RELATIVE
        if not parquet_dir.exists() or not parquet_dir.is_dir():
            return None
        if not any(parquet_dir.glob("*.parquet")):
            return None
        parquet = parquet_dir
        column = "flood_water_frequency_pct"
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
    elif variable_id in ("ndvi", "vci"):
        if variable_id == "vci":
            vci_dir = settings.data_dir / VCI_PARQUET_DIR_RELATIVE
            if vci_dir.exists() and vci_dir.is_dir() and any(vci_dir.glob("*.parquet")):
                parquet = vci_dir
                column = "vci"
                where = ["CAST(district_id AS VARCHAR) = ?"]
                params = [str(district_id)]
            else:
                parquet = get_parquet_file(VEGETATION_PARQUET_RELATIVE, optional=True)
                if parquet is None:
                    return None
                column = "vci"
                where = ["district_id = ?"]
                params = [str(district_id)]
        else:
            parquet = get_parquet_file(VEGETATION_PARQUET_RELATIVE, optional=True)
            if parquet is None:
                return None
            column = "ndvi"
            where = ["district_id = ?"]
            params = [str(district_id)]
    elif variable_id in ("spi3", "spi6", "spi12"):
        spi_dir = settings.data_dir / SPI_PARQUET_GLOB_RELATIVE
        if not spi_dir.exists():
            return None
        parquet = spi_dir
        column = variable_id
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
        parquet_source = f"{spi_dir.as_posix()}/{variable_id}_monthly_*.parquet"
        # override below by setting parquet as a file-like path
        parquet = Path(parquet_source)
    elif variable_id == "spei6":
        spei_dir = settings.data_dir / SPEI_PARQUET_GLOB_RELATIVE
        if not spei_dir.exists():
            return None
        column = "spei6"
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
        parquet = Path(f"{spei_dir.as_posix()}/spei6_monthly_*.parquet")
    elif variable_id in ("cdd", "r20mm", "gdd"):
        etccdi_dir = settings.data_dir / ETCCDI_PARQUET_GLOB_RELATIVE
        if not etccdi_dir.exists():
            return None
        column = variable_id
        where = ["CAST(district_id AS VARCHAR) = ?"]
        params = [str(district_id)]
        parquet = Path(f"{etccdi_dir.as_posix()}/{variable_id}_yearly_*.parquet")
    else:
        return None

    if start_date is not None:
        where.append("CAST(date AS DATE) >= ?")
        params.append(start_date)
    if end_date is not None:
        where.append("CAST(date AS DATE) <= ?")
        params.append(end_date)

    # Support both: directory scans and explicit wildcard file sources.
    parquet_source = (
        f"{parquet.as_posix()}/*.parquet" if parquet.is_dir() else parquet.as_posix()
    )
    sql = f"""
        SELECT CAST(date AS DATE) AS date, {column} AS value
        FROM read_parquet('{parquet_source}')
        WHERE {" AND ".join(where)}
          AND {column} IS NOT NULL
          AND CAST(date AS DATE) IS NOT NULL
        ORDER BY date
    """
    try:
        df = db_client.fetch_df(sql, *params)
    except Exception as exc:  # pylint: disable=broad-except  # pragma: no cover
        logger.warning("Parquet timeseries query failed for %s/%s: %s", district_id, variable_id, exc)
        return None
    if df.empty:
        return EMPTY_TIMESERIES.copy()
    df["date"] = pd.to_datetime(df["date"])
    return df.reset_index(drop=True)


def _normalize_date(value: object) -> Optional[date]:
    if value is None:
        return None
    parsed = pd.to_datetime(value, errors="coerce")  # type: ignore[arg-type]
    if pd.isna(parsed):
        return None
    return parsed.date()


def _gee_client_for(variable_id: str):
    if not settings.gee_enabled:
        logger.warning("GEE disabled, cannot serve %s", variable_id)
        return None
    gee_client = get_gee_client()
    if not gee_client:
        logger.warning("GEE client unavailable for %s", variable_id)
        return None
    if not gee_client.supports(variable_id):
        logger.warning("GEE does not support variable %s", variable_id)
        return None
    return gee_client


def _gee_timeseries(
    district_id: str,
    variable_id: str,
    start_date: Optional[date],
    end_date: Optional[date],
) -> Optional[pd.DataFrame]:
    gee_client = _gee_client_for(variable_id)
    if not gee_client:
        return EMPTY_TIMESERIES.copy()
    try:
        gee_df = gee_client.get_timeseries(district_id, variable_id, start_date, end_date)
    except Exception as exc:  # pylint: disable=broad-except  # pragma: no cover
        logger.warning("GEE timeseries failed for %s/%s: %s", district_id, variable_id, exc)
        return EMPTY_TIMESERIES.copy()
    if gee_df.empty:
        return EMPTY_TIMESERIES.copy()
    gee_df["date"] = pd.to_datetime(gee_df["date"])
    gee_df = gee_df.sort_values("date")
    return gee_df.reset_index(drop=True)


def _gee_snapshot_map(variable_id: str, target_date: Optional[date]) -> Optional[pd.DataFrame]:
    gee_client = _gee_client_for(variable_id)
    if not gee_client:
        return EMPTY_SNAPSHOT.copy()
    try:
        gee_df = gee_client.get_snapshot_map(variable_id, target_date)
    except Exception as exc:  # pylint: disable=broad-except  # pragma: no cover
        logger.warning("GEE snapshot failed for %s: %s", variable_id, exc)
        return EMPTY_SNAPSHOT.copy()
    if gee_df.empty:
        return EMPTY_SNAPSHOT.copy()
    gee_df["district_id"] = gee_df["district_id"].astype(str)
    return gee_df.reset_index(drop=True)


def get_timeseries(
    district_id: str,
    variable_id: str,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    data_id: Optional[str] = None,
) -> pd.DataFrame:
    """Return a filtered DataFrame for the requested district/variable.

    Phase 1 dual-ID:
    - `district_id` is the local ID used for UI + local geometries (GEE).
    - `data_id` is an optional legacy numeric code (e.g., GAUL ADM2) used for Parquet queries.
    """
    logger.info(
        "Requesting timeseries district=%s variable=%s start=%s end=%s",
        district_id,
        variable_id,
        start_date,
        end_date,
    )

    cache_key = (
        str(district_id),
        str(variable_id),
        str(data_id) if data_id else None,
        (start_date.isoformat() if start_date else None),
        (end_date.isoformat() if end_date else None),
    )
    cached = None if variable_id in INDEX_VARIABLE_IDS else _cache_get(cache_key)
    if cached is not None:
        return cached

    # Try Parquet first.
    #
    # Real fix: Parquet is now built with local IDs (pk-...), so we should always try `district_id`.
    # We keep `data_id` as an optional fallback for older legacy Parquet that uses numeric GAUL IDs.
    parquet_ids_to_try: list[str] = [str(district_id)]
    if data_id and str(data_id) != str(district_id):
        parquet_ids_to_try.insert(0, str(data_id))

    parquet_supported = False
    for pid in parquet_ids_to_try:
        parquet_df = _parquet_timeseries(pid, variable_id, start_date, end_date)
        if parquet_df is None:
            continue
        parquet_supported = True
        if not parquet_df.empty:
            logger.debug("Served timeseries from Parquet for %s/%s (pid=%s)", district_id, variable_id, pid)
            if variable_id not in INDEX_VARIABLE_IDS:
                _cache_set(cache_key, parquet_df)
            return cast(pd.DataFrame, parquet_df)

    # If Parquet is supported but empty/missing for this district, fall back to GEE for reliability.
    gee_df = _gee_timeseries(str(district_id), variable_id, start_date, end_date)
    if gee_df is not None and not gee_df.empty:
        logger.debug("Served timeseries from GEE for %s/%s", district_id, variable_id)
        if variable_id not in INDEX_VARIABLE_IDS:
            _cache_set(cache_key, gee_df)
        return cast(pd.DataFrame, gee_df)

    # If GEE is empty or None, return empty timeseries.
    if parquet_supported:
        return EMPTY_TIMESERIES.copy()
    return EMPTY_TIMESERIES.copy()


def _parquet_snapshot_map(
    variable_id: str,
    target_date: Optional[date],
) -> pd.DataFrame:
    source = SNAPSHOT_PARQUET_SOURCES.get(variable_id)
    if not source:
        return EMPTY_SNAPSHOT.copy()
    relative_path = source["path"]
    fallback_file = source.get("file")
    column = source["column"]
    wildcard_chars = {"*", "?", "["}
    if any(char in relative_path for char in wildcard_chars):
        matches = list(settings.data_dir.glob(relative_path))
        if not matches:
            return EMPTY_SNAPSHOT.copy()
        parquet_source = (settings.data_dir / relative_path).as_posix()
    else:
        source_path = settings.data_dir / relative_path
        if source_path.exists() and source_path.is_dir():
            if any(source_path.glob("*.parquet")):
                parquet_source = f"{source_path.as_posix()}/*.parquet"
            elif fallback_file:
                fallback_path = get_parquet_file(fallback_file, optional=True)
                if fallback_path is None:
                    return EMPTY_SNAPSHOT.copy()
                parquet_source = fallback_path.as_posix()
            else:
                return EMPTY_SNAPSHOT.copy()
        elif source_path.exists():
            parquet_source = source_path.as_posix()
        elif fallback_file:
            fallback_path = get_parquet_file(fallback_file, optional=True)
            if fallback_path is None:
                return EMPTY_SNAPSHOT.copy()
            parquet_source = fallback_path.as_posix()
        else:
            return EMPTY_SNAPSHOT.copy()

    if target_date is None:
        # One row per district: the newest date that actually has a value.
        # A shared max(date) can be a file date where this column is still null.
        # Aggregating keeps one row per district in memory; a window function
        # would buffer and sort the whole multi-year dataset.
        sql = f"""
            SELECT max(CAST(date AS DATE)) AS date,
                   CAST(district_id AS VARCHAR) AS district_id,
                   arg_max({column}, CAST(date AS DATE)) AS value
            FROM read_parquet('{parquet_source}')
            WHERE {column} IS NOT NULL
              AND CAST(date AS DATE) IS NOT NULL
            GROUP BY CAST(district_id AS VARCHAR)
        """
        try:
            df = db_client.fetch_df(sql)
        except Exception as exc:  # pylint: disable=broad-except  # pragma: no cover
            logger.warning("Parquet latest snapshot query failed for %s: %s", variable_id, exc)
            return EMPTY_SNAPSHOT.copy()
        if df.empty:
            return EMPTY_SNAPSHOT.copy()
        df["date"] = pd.to_datetime(df["date"]).dt.date
        df["district_id"] = df["district_id"].astype(str)
        return df.reset_index(drop=True)

    sql = f"""
        SELECT CAST(date AS DATE) AS date,
               CAST(district_id AS VARCHAR) AS district_id,
               {column} AS value
        FROM read_parquet('{parquet_source}')
        WHERE CAST(date AS DATE) = ?
          AND {column} IS NOT NULL
    """
    def query_snapshot(date_value: date) -> pd.DataFrame:
        try:
            return db_client.fetch_df(sql, date_value)
        except Exception as exc:  # pylint: disable=broad-except  # pragma: no cover
            logger.warning(
                "Parquet snapshot query failed for %s on %s: %s",
                variable_id,
                date_value,
                exc,
            )
            return EMPTY_SNAPSHOT.copy()

    df = query_snapshot(target_date)
    if df.empty:
        return EMPTY_SNAPSHOT.copy()
    df["date"] = pd.to_datetime(df["date"]).dt.date
    df["district_id"] = df["district_id"].astype(str)
    return df.reset_index(drop=True)


def get_latest_snapshots(
    district_id: str,
    variable_ids: Optional[Iterable[str]] = None,
) -> Dict[str, Optional[Dict[str, object]]]:
    """Return the most recent observation per variable for a district."""
    ids = list(variable_ids or [])
    snapshots: Dict[str, Optional[Dict[str, object]]] = {}

    for variable_id in ids:
        map_df = get_snapshot_map(variable_id, None)
        if map_df.empty:
            snapshots[variable_id] = None
            continue
        district_rows = map_df[map_df["district_id"] == str(district_id)]
        if district_rows.empty:
            snapshots[variable_id] = None
            continue
        latest = district_rows.sort_values(by="date").iloc[-1]
        value = latest["value"]
        snapshots[variable_id] = {
            "date": latest["date"],
            "value": float(value) if value is not None and pd.notna(value) else None,
        }

    return snapshots


_SNAPSHOT_CACHE: Dict[Tuple[str, Optional[str]], Tuple[datetime, pd.DataFrame]] = {}


def get_snapshot_map(
    variable_id: str,
    target_date: Optional[date] = None,
) -> pd.DataFrame:
    """Return observations for all districts on a date (or latest if omitted)."""
    logger.info("Requesting snapshot variable=%s target_date=%s", variable_id, target_date)
    if target_date:
        target_date = _normalize_date(target_date)

    ttl_seconds = max(0, int(getattr(settings, "cache_ttl", 0) or 0))
    cache_key = (str(variable_id), target_date.isoformat() if target_date else None)
    cached = _SNAPSHOT_CACHE.get(cache_key)
    if cached and (datetime.utcnow() - cached[0]).total_seconds() <= ttl_seconds:
        return cached[1].copy()

    if variable_id in SNAPSHOT_PARQUET_SOURCES:
        parquet_df = _parquet_snapshot_map(variable_id, target_date)
        if not parquet_df.empty:
            if ttl_seconds > 0:
                _SNAPSHOT_CACHE[cache_key] = (datetime.utcnow(), parquet_df.copy())
            return cast(pd.DataFrame, parquet_df)

    gee_df = _gee_snapshot_map(variable_id, target_date)
    logger.debug("Served snapshot from GEE for %s", variable_id)
    return cast(pd.DataFrame, gee_df)


def get_latest_snapshot_map(variable_id: str) -> pd.DataFrame:
    """Return the most recent observation for all districts for a variable."""
    return get_snapshot_map(variable_id)

