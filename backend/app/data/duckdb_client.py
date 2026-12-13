from __future__ import annotations

from pathlib import Path
from typing import Any, Optional, Set

import duckdb
from duckdb import DuckDBPyConnection

from ..config import settings
from .parquet_reader import get_parquet_file


class DuckDBClient:
    """Manage DuckDB connections and queries for Parquet-backed data."""

    def __init__(self) -> None:
        self._conn: Optional[DuckDBPyConnection] = None
        self._db_path: Optional[Path] = None

    def connect(self) -> DuckDBPyConnection:
        """Initialize the DuckDB connection if needed and return it."""
        if self._conn is None:
            data_dir = settings.data_dir
            data_dir.mkdir(parents=True, exist_ok=True)

            # In-memory DB for now; swap to file if you need persistence
            self._conn = duckdb.connect()
            spill_dir = data_dir / "cache" / "duckdb_tmp"
            spill_dir.mkdir(parents=True, exist_ok=True)
            self._conn.execute(f"SET memory_limit = '{settings.duckdb_memory_limit}'")
            self._conn.execute(f"SET threads = {int(settings.duckdb_threads)}")
            self._conn.execute(f"SET temp_directory = '{spill_dir.as_posix()}'")
            self._conn.execute("SET preserve_insertion_order = false")
            self._conn.execute("INSTALL spatial")
            self._conn.execute("LOAD spatial")

        return self._conn

    def close(self) -> None:
        """Close the DuckDB connection."""
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    def query(self, sql: str, *params: Any):
        """Run a SQL query and return the DuckDB cursor result."""
        conn = self.connect()
        return conn.execute(sql, params)

    def fetch_df(self, sql: str, *params: Any):
        """Run a SQL query and return a pandas DataFrame."""
        return self.query(sql, *params).fetchdf()

    def _region_districts_parquet(self) -> Path:
        """Prefer the mapped districts parquet if present (Phase 1 dual-ID migration)."""
        mapped = get_parquet_file("vector/regions/pakistan-districts.mapped.parquet", optional=True)
        if mapped is not None:
            return mapped
        return get_parquet_file("vector/regions/pakistan-districts.parquet")

    def _parquet_columns(self, parquet: Path) -> Set[str]:
        """Return available column names for a parquet file."""
        sql = f"DESCRIBE SELECT * FROM read_parquet('{parquet.as_posix()}')"
        df = self.fetch_df(sql)
        if "column_name" not in df.columns:
            return set()
        return set(df["column_name"].astype(str).tolist())

    def get_districts(self):
        """Return all districts joined with their provinces."""
        parquet = self._region_districts_parquet()
        cols = self._parquet_columns(parquet)
        optional = ["data_id", "data_name", "data_province_id", "data_province_name"]
        optional_select = [
            col if col in cols else f"NULL AS {col}"
            for col in optional
        ]
        sql = f"""
            SELECT
                district_name,
                district_id,
                province_name,
                province_id,
                geometry,
                {", ".join(optional_select)}
            FROM read_parquet('{parquet.as_posix()}')
            ORDER BY province_name, district_name
        """
        return self.fetch_df(sql)

    def get_district_geometries(self):
        """Return district geometries encoded as GeoJSON strings."""
        parquet = self._region_districts_parquet()
        cols = self._parquet_columns(parquet)
        optional = ["data_id", "data_name", "data_province_id", "data_province_name"]
        optional_select = [col if col in cols else f"NULL AS {col}" for col in optional]
        sql = f"""
            SELECT
                district_name,
                district_id,
                province_name,
                province_id,
                ST_AsGeoJSON(ST_GeomFromWKB(geometry)) AS geometry_geojson,
                {", ".join(optional_select)}
            FROM read_parquet('{parquet.as_posix()}')
            ORDER BY province_name, district_name
        """
        return self.fetch_df(sql)

    def get_provinces(self):
        """
        Return all provinces.

        IMPORTANT:
        We derive provinces from the districts parquet to guarantee province_id consistency
        (local IDs like `pk-sindh`, `pk-punjab`, etc.). The legacy provinces parquet may contain
        older numeric IDs, which breaks province→district filtering in the frontend.
        """
        districts_parquet = self._region_districts_parquet()
        sql = f"""
            SELECT DISTINCT
                province_name,
                province_id
            FROM read_parquet('{districts_parquet.as_posix()}')
            WHERE province_id IS NOT NULL
            ORDER BY province_name
        """
        return self.fetch_df(sql)


db_client = DuckDBClient()