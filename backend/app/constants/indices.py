"""Canonical list of climate indices."""

from __future__ import annotations

CLIMATE_INDICES = [
    {
        "id": "spi3",
        "name": "SPI-3",
        "description": "Standardized Precipitation Index over 3 months (short-term drought)",
        "unit": "index",
        "source": "CHIRPS",
    },
    {
        "id": "spi6",
        "name": "SPI-6",
        "description": "Standardized Precipitation Index over 6 months (seasonal drought)",
        "unit": "index",
        "source": "CHIRPS",
    },
    {
        "id": "spi12",
        "name": "SPI-12",
        "description": "Standardized Precipitation Index over 12 months (hydrological drought)",
        "unit": "index",
        "source": "CHIRPS",
    },
    {
        "id": "spei6",
        "name": "SPEI-6",
        "description": "Standardized Precipitation Evapotranspiration Index over 6 months",
        "unit": "index",
        "source": "CHIRPS + ERA5",
    },
    {
        "id": "vci",
        "name": "Vegetation Condition Index",
        "description": "NDVI-based crop stress indicator",
        "unit": "%",
        "source": "MODIS",
    },
    {
        "id": "gdd",
        "name": "Growing Degree Days",
        "description": "Sum of Tmean - 10°C for crop development",
        "unit": "°C-days",
        "source": "ERA5",
    },
    {
        "id": "cdd",
        "name": "Consecutive Dry Days",
        "description": "Maximum length of dry spell (precip < 1 mm)",
        "unit": "days",
        "source": "CHIRPS",
    },
    {
        "id": "r20mm",
        "name": "Heavy Precipitation Days (R20mm)",
        "description": "Number of days with rainfall ≥ 20 mm",
        "unit": "days",
        "source": "CHIRPS",
    },
]

