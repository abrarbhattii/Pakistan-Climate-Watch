from datetime import date, timedelta

import geopandas as gpd
import pandas as pd
import pytest
from shapely.geometry import box

from data_pipeline.jobs.validate_refresh_outputs import validate_refresh_outputs


def _write_frame(path, records):
    path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(records).to_parquet(path, index=False)


def _write_valid_datasets(data_dir):
    districts = ["district-a", "district-b"]
    regions = gpd.GeoDataFrame(
        {"district_id": districts},
        geometry=[box(60, 25, 61, 26), box(61, 25, 62, 26)],
        crs="EPSG:4326",
    )
    region_path = data_dir / "vector/regions/pakistan-districts.mapped.parquet"
    region_path.parent.mkdir(parents=True, exist_ok=True)
    regions.to_parquet(region_path, index=False)

    daily = (date.today() - timedelta(days=1)).isoformat()
    ndvi_date = (date.today() - timedelta(days=15)).isoformat()
    flood_date = (date.today() - timedelta(days=30)).isoformat()

    _write_frame(
        data_dir / "timeseries/temperature/district_daily/2026.parquet",
        [
            {
                "date": daily,
                "district_id": district,
                "temp_min": 10.0,
                "temp_mean": 20.0,
                "temp_max": 30.0,
            }
            for district in districts
        ],
    )
    _write_frame(
        data_dir / "timeseries/rainfall/chirps_district_daily/2026.parquet",
        [{"date": daily, "district_id": district, "rainfall_mm": 1.0} for district in districts],
    )
    _write_frame(
        data_dir / "timeseries/vegetation/ndvi_district_16day.parquet",
        [{"date": ndvi_date, "district_id": district, "ndvi": 0.4} for district in districts],
    )
    _write_frame(
        data_dir / "timeseries/flood/flood_extent/2026.parquet",
        [
            {"date": flood_date, "district_id": district, "flood_extent_km2": 1.5}
            for district in districts
        ],
    )
    _write_frame(
        data_dir / "timeseries/flood/flood_water_frequency/2026.parquet",
        [
            {"date": flood_date, "district_id": district, "flood_water_frequency_pct": 12.0}
            for district in districts
        ],
    )


def test_refresh_validation_accepts_complete_valid_outputs(tmp_path):
    _write_valid_datasets(tmp_path)

    validate_refresh_outputs(tmp_path)


def test_refresh_validation_rejects_duplicate_observations(tmp_path):
    _write_valid_datasets(tmp_path)
    rainfall_path = tmp_path / "timeseries/rainfall/chirps_district_daily/2026.parquet"
    rainfall = pd.read_parquet(rainfall_path)
    pd.concat([rainfall, rainfall.iloc[[0]]], ignore_index=True).to_parquet(
        rainfall_path,
        index=False,
    )

    with pytest.raises(ValueError, match="rainfall has 1 duplicate"):
        validate_refresh_outputs(tmp_path)
