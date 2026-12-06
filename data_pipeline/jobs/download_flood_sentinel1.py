"""Compute Sentinel-1 flood extent and water frequency per district."""

from __future__ import annotations

import argparse
import random
import sys
import time
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

import ee  # type: ignore[attr-defined]  # pylint: disable=no-member
import pandas as pd

from data_pipeline.config.pipeline_settings import DATA_DIR

# Ensure repo root is on sys.path so `import data_pipeline...` works even when
# executing this file via `python data_pipeline/jobs/...` on Windows.
REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

try:
    from data_pipeline.gee.auth import get_pakistan_districts, initialize_gee
    from data_pipeline.gee.sentinel1_collections import get_sentinel1_grd
except ModuleNotFoundError:
    PIPELINE_SRC = REPO_ROOT / "data_pipeline"
    if str(PIPELINE_SRC) not in sys.path:
        sys.path.insert(0, str(PIPELINE_SRC))
    from gee.auth import get_pakistan_districts, initialize_gee  # type: ignore[no-redef]
    from gee.sentinel1_collections import get_sentinel1_grd  # type: ignore[no-redef]

# Use the configured data root so running from different working directories
# doesn't silently write to the wrong place.
EXTENT_DIR = DATA_DIR / "timeseries" / "flood" / "flood_extent"
FREQUENCY_DIR = DATA_DIR / "timeseries" / "flood" / "flood_water_frequency"


def _getinfo_with_retry(
    obj,
    *,
    label: str,
    max_attempts: int = 6,
    base_delay_s: float = 2.0,
    max_delay_s: float = 60.0,
):
    """
    Earth Engine Cloud API calls can intermittently fail (RemoteDisconnected, transient 5xx, etc.).
    This wraps `getInfo()` with exponential backoff + jitter so long jobs can continue.
    """
    last_err: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            return obj.getInfo()
        except Exception as e:  # noqa: BLE001 - we want to retry all transient EE/network errors
            last_err = e
            if attempt >= max_attempts:
                break
            delay = min(max_delay_s, base_delay_s * (2 ** (attempt - 1)))
            # Add small jitter to avoid thundering herd when rerunning
            delay = delay * (0.7 + 0.6 * random.random())
            print(
                f"⚠️  Earth Engine request failed ({label}) attempt {attempt}/{max_attempts}: {e}\n"
                f"    Retrying in {delay:.1f}s..."
            )
            time.sleep(delay)
    assert last_err is not None
    raise last_err


def month_ranges(start: date, end: date) -> Iterable[Tuple[date, date]]:
    cursor = date(start.year, start.month, 1)
    while cursor <= end:
        next_month = (cursor.replace(day=28) + timedelta(days=4)).replace(day=1)
        month_end = next_month - timedelta(days=1)
        yield cursor, min(month_end, end)
        cursor = next_month


def _write_year_partition(df: pd.DataFrame, out_dir: Path, year: int) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / f"{year}.parquet"
    if target.exists():
        existing = pd.read_parquet(target)
        # Normalize types so dedup works even if earlier runs wrote different dtypes.
        if "date" in existing.columns:
            existing["date"] = pd.to_datetime(existing["date"]).dt.date
        if "district_id" in existing.columns:
            existing["district_id"] = existing["district_id"].astype(str)
        df = pd.concat([existing, df], ignore_index=True)
        df.drop_duplicates(subset=["district_id", "date"], keep="last", inplace=True)

    # Atomic write: write to temp and replace, to avoid corrupting the partition
    # if the job is interrupted mid-write.
    tmp = target.with_suffix(".parquet.tmp")
    if tmp.exists():
        tmp.unlink()
    df.to_parquet(tmp, compression="zstd", index=False)
    tmp.replace(target)


def _feature_key(props: Dict[str, object]) -> Tuple[str, str, str, str]:
    district_id = str(props.get("district_id") or props.get("ADM2_CODE") or "")
    district_name = str(props.get("district_name") or props.get("ADM2_NAME") or "")
    province_id = str(props.get("province_id") or props.get("ADM1_CODE") or "")
    province_name = str(props.get("province_name") or props.get("ADM1_NAME") or "")
    return district_id, district_name, province_id, province_name


def _to_db(image):
    return image.log10().multiply(10.0)


def _month_stats(
    districts: ee.FeatureCollection,
    month_start: date,
    month_end: date,
    threshold_db: float,
    scale: int,
    tile_scale: int = 1,
) -> List[Dict[str, object]]:
    collection = (
        get_sentinel1_grd()
        .filterDate(month_start.isoformat(), (month_end + timedelta(days=1)).isoformat())
        .filterBounds(districts.geometry())
    )
    if _getinfo_with_retry(collection.size(), label=f"collection.size {month_start}") == 0:
        return []

    def water_mask(img):
        vv_db = _to_db(img.select("VV"))
        return vv_db.lt(threshold_db).rename("water")

    water_masks = collection.map(water_mask)
    water_frequency = water_masks.mean().multiply(100).rename("water_frequency_pct")
    water_extent = water_masks.max().rename("water_extent")
    water_area_km2 = (
        water_extent.multiply(ee.Image.pixelArea()).divide(1_000_000).rename("flood_extent_km2")
    )

    freq_fc = water_frequency.reduceRegions(
        collection=districts,
        reducer=ee.Reducer.mean(),
        scale=scale,
        tileScale=tile_scale,
    )
    area_fc = water_area_km2.reduceRegions(
        collection=districts,
        reducer=ee.Reducer.sum(),
        scale=scale,
        tileScale=tile_scale,
    )

    freq_features = _getinfo_with_retry(freq_fc, label=f"freq_fc.getInfo {month_start}").get(
        "features", []
    )
    area_features = _getinfo_with_retry(area_fc, label=f"area_fc.getInfo {month_start}").get(
        "features", []
    )

    rows: Dict[str, Dict[str, object]] = {}
    date_label = month_start.isoformat()

    for feat in freq_features:
        props = feat.get("properties", {})
        district_id, district_name, province_id, province_name = _feature_key(props)
        if not district_id:
            continue
        rows[district_id] = {
            "date": date_label,
            "district_id": district_id,
            "district_name": district_name,
            "province_id": province_id,
            "province_name": province_name,
            "flood_water_frequency_pct": props.get("mean"),
        }

    for feat in area_features:
        props = feat.get("properties", {})
        district_id, district_name, province_id, province_name = _feature_key(props)
        if not district_id:
            continue
        row = rows.setdefault(
            district_id,
            {
                "date": date_label,
                "district_id": district_id,
                "district_name": district_name,
                "province_id": province_id,
                "province_name": province_name,
            },
        )
        row["flood_extent_km2"] = props.get("sum")

    return list(rows.values())


def download_flood_sentinel1(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    threshold_db: float = -17.0,
    scale: int = 30,
    tile_scale: int = 1,
) -> None:
    if not initialize_gee():
        raise SystemExit("Earth Engine initialization failed.")

    start = date.fromisoformat(start_date) if start_date else date.today() - timedelta(days=365)
    end = date.fromisoformat(end_date) if end_date else date.today() - timedelta(days=1)

    districts = get_pakistan_districts()

    for month_start, month_end in month_ranges(start, end):
        print(f"Processing {month_start} → {month_end}")
        rows = _month_stats(districts, month_start, month_end, threshold_db, scale, tile_scale)
        if not rows:
            continue

        extent_month = [
            {
                "date": row.get("date"),
                "district_id": row.get("district_id"),
                "district_name": row.get("district_name"),
                "province_id": row.get("province_id"),
                "province_name": row.get("province_name"),
                "flood_extent_km2": row.get("flood_extent_km2"),
            }
            for row in rows
            if row.get("flood_extent_km2") is not None
        ]
        freq_month = [
            {
                "date": row.get("date"),
                "district_id": row.get("district_id"),
                "district_name": row.get("district_name"),
                "province_id": row.get("province_id"),
                "province_name": row.get("province_name"),
                "flood_water_frequency_pct": row.get("flood_water_frequency_pct"),
            }
            for row in rows
            if row.get("flood_water_frequency_pct") is not None
        ]

        year = month_start.year
        if extent_month:
            extent_df = pd.DataFrame(extent_month)
            extent_df["date"] = pd.to_datetime(extent_df["date"]).dt.date
            extent_df["district_id"] = extent_df["district_id"].astype(str)
            _write_year_partition(extent_df, EXTENT_DIR, year)
        if freq_month:
            freq_df = pd.DataFrame(freq_month)
            freq_df["date"] = pd.to_datetime(freq_df["date"]).dt.date
            freq_df["district_id"] = freq_df["district_id"].astype(str)
            _write_year_partition(freq_df, FREQUENCY_DIR, year)

    print("✅ Sentinel-1 flood products saved.")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Download Sentinel-1 flood products.")
    parser.add_argument("--start-date", help="Start date (YYYY-MM-DD)")
    parser.add_argument("--end-date", help="End date (YYYY-MM-DD)")
    parser.add_argument(
        "--threshold-db",
        type=float,
        default=-17.0,
        help="VV backscatter threshold in dB for water masking (default: -17).",
    )
    parser.add_argument(
        "--scale",
        type=int,
        default=30,
        help="Scale in meters for reduceRegions (default: 30).",
    )
    parser.add_argument(
        "--tile-scale",
        type=int,
        default=1,
        help="Earth Engine tileScale for reduceRegions (default: 1). Increase (e.g. 2–8) if you see timeouts/memory errors.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    download_flood_sentinel1(
        start_date=args.start_date,
        end_date=args.end_date,
        threshold_db=args.threshold_db,
        scale=args.scale,
        tile_scale=args.tile_scale,
    )


if __name__ == "__main__":
    main()
