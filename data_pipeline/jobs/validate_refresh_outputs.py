"""Validate geospatial and time-series outputs before a refresh is reported successful."""

from __future__ import annotations

import argparse
from datetime import date
from pathlib import Path

import duckdb
import geopandas as gpd

from data_pipeline.config.pipeline_settings import DATA_DIR

MAX_AGE_DAYS = {
    "temperature": 14,
    "rainfall": 90,
    "ndvi": 45,
    "flood extent": 90,
    "flood frequency": 90,
}
MIN_LATEST_DISTRICT_COVERAGE = 0.95


def _sql_path(path: Path) -> str:
    return "'" + path.as_posix().replace("'", "''") + "'"


def _parquet_files(path: Path) -> list[Path]:
    if path.is_dir():
        return sorted(path.glob("*.parquet"))
    return [path] if path.is_file() else []


def _load_expected_districts(data_dir: Path, errors: list[str]) -> set[str]:
    mapped = data_dir / "vector" / "regions" / "pakistan-districts.mapped.parquet"
    districts = data_dir / "vector" / "regions" / "pakistan-districts.parquet"
    region_file = mapped if mapped.exists() else districts
    if not region_file.exists():
        errors.append(f"District boundary Parquet is missing: {region_file}")
        return set()

    frame = gpd.read_parquet(region_file)
    if "district_id" not in frame.columns:
        errors.append(f"District boundary file has no district_id column: {region_file}")
        return set()
    if frame.crs is None or frame.crs.to_epsg() != 4326:
        errors.append(f"District boundaries must use EPSG:4326: {region_file}")
    if frame.geometry.isna().any() or frame.geometry.is_empty.any() or (~frame.geometry.is_valid).any():
        errors.append(f"District boundaries contain empty or invalid geometries: {region_file}")

    expected = set(frame["district_id"].dropna().astype(str))
    if not expected:
        errors.append(f"District boundary file contains no district IDs: {region_file}")
    if len(expected) != len(frame):
        errors.append(f"District boundary file contains missing or duplicate district IDs: {region_file}")
    return expected


def _validate_series(
    conn: duckdb.DuckDBPyConnection,
    label: str,
    path: Path,
    value_ranges: dict[str, tuple[float, float]],
    expected_districts: set[str],
    errors: list[str],
    *,
    max_age_days: int,
    ordered_columns: tuple[str, str, str] | None = None,
) -> None:
    files = _parquet_files(path)
    if not files:
        errors.append(f"{label} Parquet output is missing: {path}")
        return

    parquet = path / "*.parquet" if path.is_dir() else path
    source = f"read_parquet({_sql_path(parquet)})"
    columns = {
        row[0]
        for row in conn.execute(f"DESCRIBE SELECT * FROM {source}").fetchall()
    }
    required = {"date", "district_id", *value_ranges}
    missing = required - columns
    if missing:
        errors.append(f"{label} is missing columns: {', '.join(sorted(missing))}")
        return

    summary = conn.execute(
        f"""
        SELECT
            COUNT(*),
            COUNT(*) FILTER (
                WHERE TRY_CAST(date AS DATE) IS NULL OR district_id IS NULL
            ),
            MIN(TRY_CAST(date AS DATE)),
            MAX(TRY_CAST(date AS DATE)),
            COUNT(DISTINCT CAST(district_id AS VARCHAR))
        FROM {source}
        """
    ).fetchone()
    row_count, invalid_keys, first_date, last_date, district_count = summary
    if row_count == 0:
        errors.append(f"{label} has no rows.")
        return
    if invalid_keys:
        errors.append(f"{label} has {invalid_keys} rows with an invalid date or missing district ID.")
    if first_date is None or last_date is None:
        errors.append(f"{label} has no valid observation dates.")
        return

    duplicate_groups = conn.execute(
        f"""
        SELECT COUNT(*)
        FROM (
            SELECT CAST(district_id AS VARCHAR), TRY_CAST(date AS DATE)
            FROM {source}
            GROUP BY 1, 2
            HAVING COUNT(*) > 1
        )
        """
    ).fetchone()[0]
    if duplicate_groups:
        errors.append(f"{label} has {duplicate_groups} duplicate district/date groups.")

    observed_districts = {
        row[0]
        for row in conn.execute(
            f"SELECT DISTINCT CAST(district_id AS VARCHAR) FROM {source} WHERE district_id IS NOT NULL"
        ).fetchall()
    }
    unknown_districts = observed_districts - expected_districts
    if unknown_districts:
        errors.append(
            f"{label} contains {len(unknown_districts)} district IDs absent from the current boundaries."
        )
    if not expected_districts.issubset(observed_districts):
        missing_count = len(expected_districts - observed_districts)
        errors.append(f"{label} is missing {missing_count} districts from its history.")

    latest_coverage = conn.execute(
        f"""
        SELECT COUNT(DISTINCT CAST(district_id AS VARCHAR))
        FROM {source}
        WHERE TRY_CAST(date AS DATE) = ?
        """,
        [last_date],
    ).fetchone()[0]
    if expected_districts:
        coverage = latest_coverage / len(expected_districts)
        if coverage < MIN_LATEST_DISTRICT_COVERAGE:
            errors.append(
                f"{label} latest-date district coverage is {coverage:.1%}; "
                f"requires at least {MIN_LATEST_DISTRICT_COVERAGE:.0%}."
            )

    age_days = (date.today() - last_date).days
    if age_days < 0:
        errors.append(f"{label} has a future observation date: {last_date}.")
    elif age_days > max_age_days:
        errors.append(
            f"{label} is stale: latest date {last_date} is {age_days} days old "
            f"(limit {max_age_days})."
        )

    range_checks = []
    for column, (minimum, maximum) in value_ranges.items():
        range_checks.extend(
            (
                f"COUNT(*) FILTER (WHERE TRY_CAST({column} AS DOUBLE) IS NULL)",
                f"COUNT(*) FILTER (WHERE TRY_CAST({column} AS DOUBLE) < {minimum} "
                f"OR TRY_CAST({column} AS DOUBLE) > {maximum})",
            )
        )
    checks = conn.execute(f"SELECT {', '.join(range_checks)} FROM {source}").fetchone()
    for index, column in enumerate(value_ranges):
        null_values, out_of_range = checks[index * 2 : index * 2 + 2]
        if null_values:
            errors.append(f"{label}.{column} has {null_values} missing or non-numeric values.")
        if out_of_range:
            errors.append(f"{label}.{column} has {out_of_range} values outside its allowed range.")

    if ordered_columns:
        low, middle, high = ordered_columns
        invalid_order = conn.execute(
            f"""
            SELECT COUNT(*) FROM {source}
            WHERE TRY_CAST({low} AS DOUBLE) > TRY_CAST({middle} AS DOUBLE)
               OR TRY_CAST({middle} AS DOUBLE) > TRY_CAST({high} AS DOUBLE)
            """
        ).fetchone()[0]
        if invalid_order:
            errors.append(f"{label} has {invalid_order} rows where {low} <= {middle} <= {high} is false.")

    print(
        f"{label}: {row_count:,} rows, {district_count} districts, "
        f"{first_date} to {last_date}, latest-date coverage {latest_coverage}/{len(expected_districts)}"
    )


def validate_refresh_outputs(data_dir: Path = DATA_DIR) -> None:
    """Raise if refreshed boundaries or primary time-series outputs fail QA checks."""
    errors: list[str] = []
    expected_districts = _load_expected_districts(data_dir, errors)
    conn = duckdb.connect()
    try:
        _validate_series(
            conn,
            "temperature",
            data_dir / "timeseries" / "temperature" / "district_daily",
            {"temp_mean": (-90, 65), "temp_min": (-90, 65), "temp_max": (-90, 65)},
            expected_districts,
            errors,
            max_age_days=MAX_AGE_DAYS["temperature"],
            ordered_columns=("temp_min", "temp_mean", "temp_max"),
        )
        _validate_series(
            conn,
            "rainfall",
            data_dir / "timeseries" / "rainfall" / "chirps_district_daily",
            {"rainfall_mm": (0, 2000)},
            expected_districts,
            errors,
            max_age_days=MAX_AGE_DAYS["rainfall"],
        )
        _validate_series(
            conn,
            "NDVI",
            data_dir / "timeseries" / "vegetation" / "ndvi_district_16day.parquet",
            {"ndvi": (-1, 1)},
            expected_districts,
            errors,
            max_age_days=MAX_AGE_DAYS["ndvi"],
        )
        _validate_series(
            conn,
            "flood extent",
            data_dir / "timeseries" / "flood" / "flood_extent",
            {"flood_extent_km2": (0, 1_000_000)},
            expected_districts,
            errors,
            max_age_days=MAX_AGE_DAYS["flood extent"],
        )
        _validate_series(
            conn,
            "flood frequency",
            data_dir / "timeseries" / "flood" / "flood_water_frequency",
            {"flood_water_frequency_pct": (0, 100)},
            expected_districts,
            errors,
            max_age_days=MAX_AGE_DAYS["flood frequency"],
        )
    finally:
        conn.close()

    if errors:
        raise ValueError("Refresh validation failed:\n- " + "\n- ".join(errors))
    print("Refresh validation passed.")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Validate the portal's refreshed datasets.")
    parser.add_argument("--data-dir", type=Path, default=DATA_DIR, help="Portal data directory.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    validate_refresh_outputs(args.data_dir)


if __name__ == "__main__":
    main()
