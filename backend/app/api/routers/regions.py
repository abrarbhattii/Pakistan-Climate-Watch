"""Endpoints for region metadata."""

from __future__ import annotations

import logging
from datetime import date as date_type
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query

from app.schemas.region import (  # pylint: disable=import-error
    ClimateSnapshot,
    District,
    DistrictDetail,
    DistrictListResponse,
    DistrictSnapshot,
    DistrictSnapshotResponse,
    FeatureCollection,
    Province,
    ProvinceListResponse,
)
from app.services import region_service, timeseries_service  # pylint: disable=import-error

router = APIRouter()
logger = logging.getLogger(__name__)
SNAPSHOT_VARIABLES: List[str] = [
    "temp_mean",
    "temp_min",
    "temp_max",
    "precipitation",
    "ndvi",
    "vci",
]


@router.get("/provinces", response_model=ProvinceListResponse)
async def get_provinces():
    """List all provinces."""
    df = region_service.list_provinces()
    provinces = [
        Province(name=row.province_name, code=row.province_id, province_id=row.province_id)
        for _, row in df.iterrows()
    ]
    return ProvinceListResponse(count=len(provinces), provinces=provinces)


@router.get("/districts", response_model=DistrictListResponse)
async def get_districts(
    province_id: Optional[str] = Query(default=None, description="Filter by province ID")
):
    """List districts, optionally filtered by province."""
    df = region_service.list_districts(province_id)
    districts = [
        District(
            name=row.district_name,
            code=row.district_id,
            district_id=row.district_id,
            province_name=row.province_name,
            province_id=row.province_id,
        )
        for _, row in df.iterrows()
    ]
    return DistrictListResponse(count=len(districts), districts=districts)


@router.get("/districts/map", response_model=FeatureCollection)
async def get_district_geojson():
    """Return a GeoJSON FeatureCollection for all districts."""
    return region_service.get_district_feature_collection()


@router.get("/snapshots/{variable_id}", response_model=DistrictSnapshotResponse)
async def get_district_snapshots(
    variable_id: str,
    target_date: Optional[date_type] = Query(
        default=None, description="Filter snapshots to a specific date (YYYY-MM-DD)."
    ),
):
    """Return snapshot values for all districts for a variable."""
    parsed_date = target_date
    logger.info("API /regions/snapshots/%s target_date=%s", variable_id, parsed_date)
    try:
        df = timeseries_service.get_snapshot_map(variable_id, parsed_date)
        logger.info("Snapshot map returned %s rows for %s", len(df), variable_id)
    except ValueError as exc:
        logger.warning("Snapshot request invalid %s: %s", variable_id, exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # pragma: no cover
        logger.error("Snapshot request failed %s: %s", variable_id, exc)
        raise HTTPException(status_code=502, detail="Snapshot service failed") from exc

    if df.empty:
        detail = f"No live data for {variable_id} on {parsed_date or 'latest'}"
        logger.warning(detail)
        raise HTTPException(status_code=404, detail=detail)

    snapshots = []
    for record in df.to_dict(orient="records"):
        value = record.get("value")
        snapshots.append(
            DistrictSnapshot(
                district_id=str(record.get("district_id")),
                date=record.get("date"),
                value=float(value) if value is not None else None,
            )
        )
    latest_date = None
    if snapshots:
        latest_date = max(
            (snapshot.date for snapshot in snapshots if snapshot.date), default=None
        )

    return DistrictSnapshotResponse(
        variable_id=variable_id,
        count=len(snapshots),
        snapshots=snapshots,
        latest_date=latest_date,
        requested_date=parsed_date,
        resolved_date=latest_date,
    )


@router.get("/districts/{district_id}", response_model=DistrictDetail)
async def get_district_detail(district_id: str):
    """Return district metadata and the latest stored value for each core variable."""
    row = region_service.get_district_by_id(district_id)
    if row is None:
        raise HTTPException(status_code=404, detail="District not found")

    district = District(
        name=row.district_name,
        code=row.district_id,
        district_id=row.district_id,
        province_name=row.province_name,
        province_id=row.province_id,
    )

    snapshots = timeseries_service.get_latest_snapshots(district_id, SNAPSHOT_VARIABLES)
    latest_values = []
    for variable_id, data in snapshots.items():
        date_value = data["date"] if data else None
        value_value = data["value"] if data else None
        latest_values.append(
            ClimateSnapshot(
                variable_id=variable_id,
                date=date_value if date_value is None or isinstance(date_value, date_type) else None,
                value=float(value_value) if value_value is not None else None,
            )
        )

    return DistrictDetail(**district.model_dump(), latest_values=latest_values)


@router.get("/demographics")
async def get_all_demographics():
    """Return demographics data for all districts (population, area from 2023 census)."""
    data = region_service.get_all_demographics()
    return data


@router.get("/demographics/{district_id}")
async def get_district_demographics(district_id: str):
    """Return demographics for a specific district.

    Returns population, area_sqkm, households from 2023 Pakistan Census.
    """
    demo = region_service.get_district_demographics(district_id)
    if demo is None:
        raise HTTPException(status_code=404, detail=f"Demographics not found for {district_id}")
    return {
        "district_id": district_id,
        **demo,
        "population_density": round(demo["population"] / demo["area_sqkm"], 1) if demo.get("area_sqkm") else None,
    }


