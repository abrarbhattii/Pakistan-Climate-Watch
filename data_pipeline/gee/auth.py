"""Earth Engine authentication and dataset helpers."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional

import ee

from data_pipeline.config.pipeline_settings import (
    DATA_DIR,
    GEE_PROJECT_ID,
    REPO_ROOT,
    is_gee_enabled,
)

DEFAULT_PROJECT = GEE_PROJECT_ID
_INITIALIZED = False
_LOCAL_DISTRICTS_CACHE: Optional[ee.FeatureCollection] = None
_LOCAL_PROVINCES_CACHE: Optional[ee.FeatureCollection] = None
_LOCAL_BOUNDARY_CACHE: Optional[ee.FeatureCollection] = None


def _service_account_credentials():
    """Load the Actions service-account key with Earth Engine scopes.

    A key picked up only through GOOGLE_APPLICATION_CREDENTIALS has no OAuth
    scopes, and Earth Engine then rejects the token with invalid_scope.
    """
    key_path = os.getenv("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
    if not key_path:
        return None
    from google.oauth2 import service_account

    return service_account.Credentials.from_service_account_file(
        key_path,
        scopes=[
            "https://www.googleapis.com/auth/earthengine",
            "https://www.googleapis.com/auth/cloud-platform",
        ],
    )


def initialize_gee(project: Optional[str] = None) -> bool:
    """Initialize Google Earth Engine."""
    if not is_gee_enabled():
        print(
            "Earth Engine is disabled by GEE_ENABLED=false, "
            "but this data pipeline requires Earth Engine."
        )
        return False
    if _INITIALIZED:
        return True
    try:
        resolved_project = project or DEFAULT_PROJECT or None
        credentials = _service_account_credentials()
        if credentials is not None:
            if resolved_project:
                ee.Initialize(credentials, project=resolved_project)
            else:
                ee.Initialize(credentials)
        elif resolved_project:
            ee.Initialize(project=resolved_project)
        else:
            ee.Initialize()
        print("✅ Earth Engine initialized")
        globals()["_INITIALIZED"] = True
        return True
    except Exception as exc:
        print(f"❌ Failed to initialize Earth Engine: {exc}")
    return False


def _resolve_local_geojson_path(filename: str) -> Optional[Path]:
    """Resolve a local GeoJSON seed path from common locations."""
    candidates = [
        DATA_DIR / "vector" / "regions" / filename,
        REPO_ROOT / "infrastructure" / "seed-data" / filename,
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    return None


def _load_geojson(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def _geojson_to_feature_collection(geojson_obj: dict) -> ee.FeatureCollection:
    """Convert a GeoJSON dict into an ee.FeatureCollection."""
    if isinstance(geojson_obj, dict) and "features" in geojson_obj:
        return ee.FeatureCollection(geojson_obj["features"])
    return ee.FeatureCollection(geojson_obj)


def get_local_pakistan_boundary() -> Optional[ee.FeatureCollection]:
    """Load local Pakistan boundary GeoJSON (if present)."""
    global _LOCAL_BOUNDARY_CACHE  # noqa: PLW0603
    if _LOCAL_BOUNDARY_CACHE is not None:
        return _LOCAL_BOUNDARY_CACHE
    path = _resolve_local_geojson_path("pakistan-boundary.geojson")
    if not path:
        return None
    _LOCAL_BOUNDARY_CACHE = _geojson_to_feature_collection(_load_geojson(path))
    return _LOCAL_BOUNDARY_CACHE


def get_local_pakistan_provinces() -> Optional[ee.FeatureCollection]:
    """Load local provinces GeoJSON (if present)."""
    global _LOCAL_PROVINCES_CACHE  # noqa: PLW0603
    if _LOCAL_PROVINCES_CACHE is not None:
        return _LOCAL_PROVINCES_CACHE
    path = _resolve_local_geojson_path("pakistan-provinces.geojson")
    if not path:
        return None
    _LOCAL_PROVINCES_CACHE = _geojson_to_feature_collection(_load_geojson(path))
    return _LOCAL_PROVINCES_CACHE


def get_local_pakistan_districts() -> Optional[ee.FeatureCollection]:
    """Load local districts GeoJSON (if present)."""
    global _LOCAL_DISTRICTS_CACHE  # noqa: PLW0603
    if _LOCAL_DISTRICTS_CACHE is not None:
        return _LOCAL_DISTRICTS_CACHE
    path = _resolve_local_geojson_path("pakistan-districts.geojson")
    if not path:
        return None
    _LOCAL_DISTRICTS_CACHE = _geojson_to_feature_collection(_load_geojson(path))
    return _LOCAL_DISTRICTS_CACHE


def _regions_source() -> str:
    """Decide whether to use local boundaries or GAUL.

    - Default: local if local GeoJSON exists, else gaul.
    - Override with env: REGIONS_SOURCE=local|gaul
    """
    env = (os.getenv("REGIONS_SOURCE") or "").strip().lower()
    if env in {"local", "gaul"}:
        return env
    # auto
    return "local" if _resolve_local_geojson_path("pakistan-districts.geojson") else "gaul"


def get_pakistan_boundary():
    """Return Pakistan boundary FeatureCollection (local preferred, GAUL fallback)."""
    if _regions_source() == "local":
        local = get_local_pakistan_boundary()
        if local is not None:
            return local
    collection = ee.FeatureCollection("FAO/GAUL/2015/level0")
    return collection.filter(ee.Filter.eq("ADM0_NAME", "Pakistan"))


def get_pakistan_provinces():
    """Return provinces FeatureCollection (local preferred, GAUL fallback)."""
    if _regions_source() == "local":
        local = get_local_pakistan_provinces()
        if local is not None:
            return local
    collection = ee.FeatureCollection("FAO/GAUL/2015/level1")
    return collection.filter(ee.Filter.eq("ADM0_NAME", "Pakistan"))


def get_pakistan_districts():
    """Return districts FeatureCollection (local preferred, GAUL fallback)."""
    if _regions_source() == "local":
        local = get_local_pakistan_districts()
        if local is not None:
            return local
    collection = ee.FeatureCollection("FAO/GAUL/2015/level2")
    return collection.filter(ee.Filter.eq("ADM0_NAME", "Pakistan"))


def get_province_by_name(name: str):
    """Filter provinces by name."""
    return get_pakistan_provinces().filter(ee.Filter.eq("ADM1_NAME", name))


def get_district_by_name(name: str):
    """Filter districts by name."""
    return get_pakistan_districts().filter(ee.Filter.eq("ADM2_NAME", name))


def test_gee_access() -> bool:
    """Basic smoke test: print Pakistan area."""
    if not initialize_gee():
        return False
    pakistan = get_pakistan_boundary()
    area_km2 = pakistan.geometry().area().divide(1e6).getInfo()
    print(f"Pakistan area: {area_km2:,.0f} km²")
    return True


if __name__ == "__main__":
    test_gee_access()

