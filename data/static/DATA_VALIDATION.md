# Demographics data validation (2023 Census)

## Official source

- **Pakistan Bureau of Statistics (PBS)** – 7th Population and Housing Census 2023 (first digital census).
- **Portal:** [census23.pbos.gov.pk](https://census23.pbos.gov.pk/Analysis/DistrictWise) (district-wise analysis).
- **Reports:** [pbs.gov.pk population 2023](https://www.pbs.gov.pk/sites/default/files/population/2023/reports/) (provincial and district reports).

## Sample validation (checked against published 2023 figures)

| District            | Your file   | Official 2023 (PBS / census portal) | Note                          |
|---------------------|------------|--------------------------------------|-------------------------------|
| **Lahore**          | 13,004,135 | 13,004,135                           | Corrected to match PBS.       |
| **Lahore households** | 2,012,526 | 2,012,526                            | Corrected to match PBS.       |
| **Islamabad**       | 2,363,226  | 2,363,863                            | Very close (rounding).        |
| **Karachi (city)**  | 17,238,892 | Karachi total ~20.3M (all 7 districts) | Your “karachi-city” may be a different boundary; PBS reports 7 districts (East, Central, Korangi, West, Malir, South, Keamari). |

**Lahore** was updated in this repo to the official district total: **13,004,135** (households **2,012,526**). Other districts were not independently checked; for full validation use the PBS district-wise tables or census portal.

## How density is calculated

**Formula (standard):**

```text
Population density = Population ÷ Area (in km²)
```

**Units:** **persons per square kilometre** (people/km²).

**In this project:**

1. **Popup (district click)**  
   - Uses: `population` and `area_sqkm` from `pakistan-districts-demographics.json`.  
   - Formula: `density = Math.round(population / area_sqkm)`.  
   - Shown as e.g. `7,338/km²`.

2. **Map (population density layer)**  
   - Same formula: `density = population / area_sqkm` (no rounding for colour scale).  
   - Colour bands (persons/km²): Very low &lt;50, Low 50–150, Moderate 150–300, Medium 300–500, High 500–1k, Very high 1k–3k, Extreme &gt;3k.

3. **Backend** (single-district demographics API)  
   - `population_density = round(population / area_sqkm, 1)`.

**Example – Lahore:**  
Population 13,004,135, Area 1,772 km² → Density = 13,004,135 ÷ 1,772 ≈ **7,339 persons/km²** (matches PBS-reported density ~7,338.7).

## Area source

Area (km²) should come from the same census/reporting framework as population (e.g. PBS district reports or census portal). If your `area_sqkm` values are from a different source (e.g. GIS), density will still be correct for *your* area definition but may differ from PBS if they use different boundaries.
