# Static data

## Demographics (population, area)

- **File:** `pakistan-districts-demographics.json`
- **Used by:** District popups (Population, Area, Density) and the toggleable **Population density** layer on the Spatial map.

### Format

```json
{
  "metadata": {
    "source": "Pakistan Bureau of Statistics",
    "source_url": "https://www.pbs.gov.pk/",
    "last_updated": "2023"
  },
  "districts": {
    "<district_id>": {
      "population": 1234567,
      "area_sqkm": 1234.5,
      "households": 200000
    }
  }
}
```

- **`district_id`** keys must match the `district_id` in your region GeoJSON/parquet (e.g. `pk-punjab-lahore`, `pk-sindh-karachi-central`). If your portal uses numeric IDs (e.g. GAUL codes), use those as keys.
- **Source:** For full 2023 census data, use [Pakistan Bureau of Statistics](https://www.pbs.gov.pk/) or the [Census 2023 portal](https://census23.pbos.gov.pk/Analysis/DistrictWise).
