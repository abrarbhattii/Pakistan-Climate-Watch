"""Download ERA5 temperature data and save as Parquet."""

# pylint: disable=no-member

from __future__ import annotations

import argparse
from datetime import date, timedelta
from pathlib import Path
from typing import Optional

import ee  # type: ignore[attr-defined]  # pylint: disable=no-member
import pandas as pd

from data_pipeline.config.pipeline_settings import DATA_DIR, LOOKBACK_DAYS
from data_pipeline.gee.auth import get_pakistan_districts, initialize_gee
from data_pipeline.gee.temperature_collections import get_era5_daily, temperature_bands

OUTPUT_FILE = DATA_DIR / "timeseries" / "temperature" / "district_daily.parquet"
OUTPUT_DIR = DATA_DIR / "timeseries" / "temperature" / "district_daily"
# Keep flattened getInfo() responses below Earth Engine's 5,000-feature limit.
CHUNK_DAYS = 30


def resolve_dates(start_date: Optional[str], end_date: Optional[str]) -> tuple[str, str]:
    """Determine the date window."""
    if end_date:
        end = date.fromisoformat(end_date)
    else:
        end = date.today() - timedelta(days=1)

    if start_date:
        start = date.fromisoformat(start_date)
    else:
        start = end - timedelta(days=LOOKBACK_DAYS)

    return start.isoformat(), end.isoformat()


def _write_year_partition(df: pd.DataFrame, year: int) -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    target = OUTPUT_DIR / f"{year}.parquet"
    if target.exists():
        existing = pd.read_parquet(target)
        df = pd.concat([existing, df], ignore_index=True)
        df.drop_duplicates(subset=["district_id", "date"], keep="last", inplace=True)
    df.to_parquet(target, compression="zstd", index=False)


def download_temperature(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    partition_by_year: bool = False,
):
    """Download ERA5 daily temperatures between start and end dates."""
    if not initialize_gee():
        raise SystemExit("Earth Engine initialization failed.")

    start_date, end_date = resolve_dates(start_date, end_date)

    bands = temperature_bands()
    collection = (
        get_era5_daily()
        .filterDate(
            start_date,
            (date.fromisoformat(end_date) + timedelta(days=1)).isoformat(),
        )
        .select(list(bands.values()))
        .map(lambda img: img.set("date", img.date().format("YYYY-MM-dd")))
    )
    districts = get_pakistan_districts()

    def annotate(img):
        celsius = img.unmask().subtract(273.15)
        renamed = celsius.rename(list(bands))
        return renamed.set("date", img.get("date"))

    def reduce_per_district(img):
        reduced = img.reduceRegions(
            collection=districts,
            reducer=ee.Reducer.mean(),
            scale=10000,
        )
        # The table needs properties only; avoid repeating district geometry per day.
        return reduced.map(
            lambda feat: ee.Feature(
                None, feat.toDictionary()
            ).set("date", img.get("date"))
        )

    rows = []
    any_samples = False
    chunk_start = date.fromisoformat(start_date)
    end_date_obj = date.fromisoformat(end_date)

    while chunk_start <= end_date_obj:
        chunk_end = min(chunk_start + timedelta(days=CHUNK_DAYS - 1), end_date_obj)
        chunk_collection = collection.filterDate(
            chunk_start.isoformat(),
            (chunk_end + timedelta(days=1)).isoformat(),
        )

        annotated = chunk_collection.map(annotate)
        district_features = annotated.map(reduce_per_district).flatten()

        features = district_features.getInfo().get("features", [])
        chunk_rows = []
        for feat in features:
            props = feat["properties"]
            if props.get("temp_mean") is None:
                continue
            chunk_rows.append(
                {
                    "date": props["date"],
                    # Local regions use district_id/province_id; GAUL uses ADM*_CODE.
                    "district_id": props.get("district_id") or props.get("ADM2_CODE"),
                    "district_name": props.get("district_name") or props.get("ADM2_NAME"),
                    "province_id": props.get("province_id") or props.get("ADM1_CODE"),
                    "province_name": props.get("province_name") or props.get("ADM1_NAME"),
                    "temp_mean": props["temp_mean"],
                    "temp_max": props["temp_max"],
                    "temp_min": props["temp_min"],
                }
            )

        if partition_by_year and chunk_rows:
            chunk_df = pd.DataFrame(chunk_rows)
            # Split by year to keep memory bounded.
            chunk_df["year"] = chunk_df["date"].astype(str).str.slice(0, 4).astype(int)
            for year, part in chunk_df.groupby("year"):
                part = part.drop(columns=["year"])
                _write_year_partition(part, int(year))
            print(f"✅ Saved temperature chunk {chunk_start} → {chunk_end} (partitioned)")
            any_samples = True
        else:
            rows.extend(chunk_rows)
            if chunk_rows:
                any_samples = True

        chunk_start = chunk_end + timedelta(days=1)

    if not any_samples:
        print(f"⚠️ No ERA5 samples found for {start_date} → {end_date}.")

    if not partition_by_year:
        df = pd.DataFrame(rows)
        OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
        df.to_parquet(OUTPUT_FILE, compression="zstd", index=False)
        print(f"✅ Saved {OUTPUT_FILE} with {len(df)} rows")


def parse_args():
    parser = argparse.ArgumentParser(description="Download ERA5 temperature data.")
    parser.add_argument("--start-date", help="Start date (YYYY-MM-DD)")
    parser.add_argument("--end-date", help="End date (YYYY-MM-DD)")
    parser.add_argument(
        "--partition-by-year",
        action="store_true",
        help="Write output as yearly Parquet files in data/timeseries/temperature/district_daily/ (recommended for full history).",
    )
    return parser.parse_args()


def main():
    args = parse_args()
    download_temperature(args.start_date, args.end_date, partition_by_year=args.partition_by_year)


if __name__ == "__main__":
    main()

