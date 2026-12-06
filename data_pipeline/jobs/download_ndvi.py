"""Download MODIS NDVI (16-day) and compute VCI per district."""

from __future__ import annotations

import argparse
from datetime import date, timedelta
from pathlib import Path
from typing import Iterable, List, Tuple

import ee  # type: ignore[attr-defined]  # pylint: disable=no-member
import pandas as pd

from data_pipeline.config.pipeline_settings import DATA_DIR
from data_pipeline.gee.auth import get_pakistan_districts, initialize_gee
from data_pipeline.gee.ndvi_collections import (
    get_modis_ndvi_collection,
    mask_modis_ndvi,
)
from data_pipeline.indices.vci_calculator import recompute_vci_baseline

OUTPUT_PATH = DATA_DIR / "timeseries" / "vegetation" / "ndvi_district_16day.parquet"
CHUNK_DAYS = 64  # limit per reduceRegions call


def date_chunks(start: date, end: date, step_days: int = CHUNK_DAYS) -> Iterable[Tuple[date, date]]:
    cursor = start
    while cursor <= end:
        chunk_end = min(cursor + timedelta(days=step_days - 1), end)
        yield cursor, chunk_end
        cursor = chunk_end + timedelta(days=1)


def reduce_chunk(
    districts: ee.FeatureCollection,
    chunk_start: date,
    chunk_end: date,
) -> List[dict]:
    start_iso = chunk_start.isoformat()
    end_iso = (chunk_end + timedelta(days=1)).isoformat()

    collection = (
        get_modis_ndvi_collection()
        .filterDate(start_iso, end_iso)
        .map(mask_modis_ndvi)
        .map(lambda img: img.set("date", img.date().format("YYYY-MM-dd")))
        .map(lambda img: img.set("period_key", img.date().format("DDD")))
    )

    rows: List[dict] = []
    collection_list = collection.toList(collection.size())
    count = collection.size().getInfo()
    for idx in range(count):
        image = ee.Image(collection_list.get(idx))
        date_str = image.get("date").getInfo()
        period_key = image.get("period_key").getInfo()
        reduced = image.reduceRegions(
            collection=districts,
            reducer=ee.Reducer.mean(),
            scale=250,
        ).getInfo()
        for feature in reduced.get("features", []):
            props = feature.get("properties", {})
            ndvi_value = props.get("ndvi") or props.get("mean")
            if ndvi_value is None:
                continue
            rows.append(
                {
                    "date": date_str,
                    "period_key": period_key,
                    # Local regions use district_id/province_id; GAUL uses ADM*_CODE.
                    "district_id": str(props.get("district_id") or props.get("ADM2_CODE")),
                    "district_name": props.get("district_name") or props.get("ADM2_NAME"),
                    "province_id": str(props.get("province_id") or props.get("ADM1_CODE")),
                    "province_name": props.get("province_name") or props.get("ADM1_NAME"),
                    "ndvi": float(ndvi_value),
                }
            )
    return rows


def load_existing() -> pd.DataFrame | None:
    if not OUTPUT_PATH.exists():
        return None
    return pd.read_parquet(OUTPUT_PATH)


def save_dataframe(df: pd.DataFrame) -> None:
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    df.sort_values(["district_id", "date"], inplace=True)
    df.to_parquet(OUTPUT_PATH, index=False, compression="zstd")


def download_ndvi(start_date: str, end_date: str) -> None:
    if not initialize_gee():
        raise SystemExit("Failed to initialize Earth Engine.")

    districts = get_pakistan_districts()

    start = date.fromisoformat(start_date)
    end = date.fromisoformat(end_date)

    rows: List[dict] = []
    for chunk_start, chunk_end in date_chunks(start, end):
        print(f"Processing {chunk_start} → {chunk_end}")
        rows.extend(reduce_chunk(districts, chunk_start, chunk_end))

    if not rows:
        print("No NDVI samples retrieved.")
        return

    df = pd.DataFrame(rows)
    df["date"] = pd.to_datetime(df["date"]).dt.date

    existing = load_existing()
    if existing is not None:
        combined = pd.concat([existing, df], ignore_index=True)
        combined.drop_duplicates(subset=["district_id", "date"], keep="last", inplace=True)
        df = combined

    # IMPORTANT: baseline must be computed across the full available history (per period_key),
    # not just the current download window. Recompute using the combined file.
    df = recompute_vci_baseline(df)
    save_dataframe(df)
    print(f"Saved {len(df)} rows to {OUTPUT_PATH}")


def parse_args():
    parser = argparse.ArgumentParser(description="Download MODIS NDVI (16-day) data.")
    parser.add_argument("--start-date", required=True, help="Start date (YYYY-MM-DD)")
    parser.add_argument("--end-date", required=True, help="End date (YYYY-MM-DD)")
    return parser.parse_args()


def main():
    args = parse_args()
    download_ndvi(args.start_date, args.end_date)


if __name__ == "__main__":
    main()

