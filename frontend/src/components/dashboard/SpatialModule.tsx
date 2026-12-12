import { useEffect, useMemo, useRef, useState } from "react";
import type { FeatureCollection as GeoJSONFeatureCollection } from "geojson";
import maplibregl, {
  LngLatBounds,
  type ExpressionSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./dashboard-modules.css";
import { useDistrictGeoJSON } from "../../hooks/useDistrictGeoJSON";
import { useDashboardStore, type SelectedRegion } from "../../state/dashboardStore";
import type { DemographicsData, DistrictSnapshotResponse } from "../../types/regions";
import { fetchDemographicsData } from "../../services/regionApi";
import { MapLegend } from '../MapLegend';
import SpatialStatsPanel from './SpatialStatsPanel';
import { getNdviColor } from "../../utils/colorScales";
type BasemapOption = { id: string; label: string; url: string };

const BASEMAPS: BasemapOption[] = [
  { id: "streets", label: "Streets", url: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json"},
  { id: "dark-canvas", label: "Dark Canvas", url: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json"},
  { id: "light-canvas", label: "Light Canvas", url: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json"},
  { id: "imagery", label: "Imagery", url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"},
  { id: "topographic", label: "Topographic", url: "https://a.tile.opentopomap.org/{z}/{x}/{y}.png"},
];

const DEFAULT_BASEMAP = BASEMAPS[0];
const SOURCE_ID = "districts";
const PAK_BOUNDARY_SOURCE = "pak-boundary";
const PAK_BOUNDARY_LAYER = "pak-boundary-outline";
const FILL_LAYER_ID = "district-fill";
const OUTLINE_LAYER_ID = "district-outline";
const SELECTION_GLOW_ID = "district-selection-glow";
const HIGHLIGHT_LAYER_ID = "district-highlight";
const CHART_HIGHLIGHT_LAYER_ID = "district-chart-highlight";

/**
 * Merge district geometries into province-level MultiPolygons.
 * Returns a FeatureCollection with one feature per province (province_id property)
 * plus one "national" feature combining everything.
 */
const buildMergedBoundaries = (
  geoData: GeoJSONFeatureCollection | undefined,
): GeoJSONFeatureCollection => {
  const empty: GeoJSONFeatureCollection = { type: "FeatureCollection", features: [] };
  if (!geoData?.features?.length) return empty;

  const byProvince = new Map<string, number[][][]>();
  const allRings: number[][][] = [];

  for (const feature of geoData.features) {
    const geom = feature.geometry as any;
    const provId = String((feature.properties as any)?.province_id ?? "");
    if (!geom) continue;

    const rings: number[][][] = [];
    if (geom.type === "Polygon") {
      rings.push(...geom.coordinates);
    } else if (geom.type === "MultiPolygon") {
      for (const poly of geom.coordinates) rings.push(...poly);
    }

    allRings.push(...rings);
    if (provId) {
      const existing = byProvince.get(provId) ?? [];
      existing.push(...rings);
      byProvince.set(provId, existing);
    }
  }

  const features: any[] = [];

  // National boundary
  if (allRings.length) {
    features.push({
      type: "Feature",
      properties: { boundary_type: "national" },
      geometry: { type: "MultiPolygon", coordinates: allRings.map((r) => [r]) },
    });
  }

  // Per-province boundaries
  for (const [provId, rings] of byProvince) {
    features.push({
      type: "Feature",
      properties: { boundary_type: "province", province_id: provId },
      geometry: { type: "MultiPolygon", coordinates: rings.map((r) => [r]) },
    });
  }

  return { type: "FeatureCollection", features };
};

const extendBounds = (bounds: LngLatBounds, coords: any): void => {
  if (!coords) return;
  if (typeof coords[0] === "number") {
    bounds.extend(coords as [number, number]);
    return;
  }
  coords.forEach((c: any) => extendBounds(bounds, c));
};

const NO_DATA_COLOR = "#94a3b8";

/**
 * Fixed color scales for consistent temporal comparison.
 * When viewing maps across different dates, the same value should always
 * appear as the same color - regardless of the data range on that day.
 */
const FIXED_COLOR_SCALES: Record<string, { min: number; max: number; colors: [number[], number[], number[]] }> = {
  // Temperature variables (°C)
  temp_mean: { min: 0, max: 45, colors: [[37, 99, 235], [255, 255, 255], [220, 38, 38]] },       // blue → white → red
  temp_max: { min: 15, max: 50, colors: [[251, 191, 36], [220, 38, 38], [127, 29, 29]] },        // amber → red → dark red
  temp_min: { min: -10, max: 35, colors: [[59, 130, 246], [255, 255, 255], [251, 191, 36]] },    // blue → white → amber
  temperature_2m: { min: 0, max: 45, colors: [[37, 99, 235], [255, 255, 255], [220, 38, 38]] },
  temperature_2m_max: { min: 15, max: 50, colors: [[251, 191, 36], [220, 38, 38], [127, 29, 29]] },
  temperature_2m_min: { min: -10, max: 35, colors: [[59, 130, 246], [255, 255, 255], [251, 191, 36]] },
  
  // Removed fixed precipitation so they automatically use dynamic bounds while keeping the premium colors
  
  // Vegetation indices
  ndvi: { min: 0, max: 0.8, colors: [[120, 53, 15], [250, 204, 21], [21, 128, 61]] },            // brown → yellow → green
  vci: { min: 0, max: 100, colors: [[127, 29, 29], [251, 191, 36], [21, 128, 61]] },             // dark red → amber → green

  // Humidity
  relative_humidity: { min: 0, max: 100, colors: [[248, 250, 252], [96, 165, 250], [30, 58, 138]] }, // white → light blue → dark blue
};

/**
 * Get color using fixed scale if available, otherwise use dynamic scaling.
 */
const colorForFixedScale = (
  variableId: string,
  value: number,
  dynamicMin: number,
  dynamicMax: number,
): { color: string; label: string } => {
  if (variableId === "precipitation" || variableId === "total_precipitation") {
    // Precipitation mapping needs to automatically adjust to the heaviest storm of the day!
    // We use a square-root stretch (pow 0.6) so weak rain still becomes visually prominent against dry areas.
    const min = 0;
    const max = Math.max(1, dynamicMax); // Never scale to less than 1mm to prevent noise 
    const linearT = Math.max(0, Math.min(1, (value - min) / (max - min)));
    const t = Math.pow(linearT, 0.6); // Non-linear rain stretch
    
    const colors = [[125, 211, 252], [37, 99, 235], [49, 46, 129]];
    const [low, mid, high] = colors;
    const blend = (a: number[], b: number[], MathT: number) =>
      a.map((v, i) => Math.round(v + (b[i] - v) * MathT));
    const rgb = t <= 0.5 ? blend(low, mid, t * 2) : blend(mid, high, (t - 0.5) * 2);
    return { 
      color: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`, 
      label: t < 0.33 ? "Dry" : t > 0.66 ? "Heavy" : "Moderate"
    };
  }

  const fixedScale = FIXED_COLOR_SCALES[variableId];
  
  if (fixedScale) {
    const { min, max, colors } = fixedScale;
    const t = Math.max(0, Math.min(1, (value - min) / (max - min)));
    const [low, mid, high] = colors;
    const blend = (a: number[], b: number[], t2: number) =>
      a.map((v, i) => Math.round(v + (b[i] - v) * t2));
    const rgb = t <= 0.5 ? blend(low, mid, t * 2) : blend(mid, high, (t - 0.5) * 2);
    const color = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    const label = t < 0.33 ? "Low" : t > 0.66 ? "High" : "Normal";
    return { color, label };
  }
  
  // Fall back to dynamic scaling for unknown variables
  return colorForLinear(value, dynamicMin, dynamicMax);
};

const formatDate = (value?: string) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    month: "short",
    year: "numeric",
  });
};

const colorForIndex = (value: number): { color: string; label: string } => {
  if (value <= -2.0) return { color: "#8B0000", label: "Extreme dry" };
  if (value <= -1.5) return { color: "#DC143C", label: "Severe dry" };
  if (value <= -1.0) return { color: "#FF4500", label: "Moderate dry" };
  if (value <= -0.5) return { color: "#FF8C00", label: "Mild dry" };
  if (value < 0.5) return { color: "#D3D3D3", label: "Normal" };
  if (value < 1.0) return { color: "#87CEEB", label: "Mild wet" };
  if (value < 1.5) return { color: "#4169E1", label: "Moderate wet" };
  if (value < 2.0) return { color: "#0000CD", label: "Very wet" };
  return { color: "#000080", label: "Extreme wet" };
};

const colorForLinear = (
  value: number,
  min: number,
  max: number,
): { color: string; label: string } => {
  if (min === max) return { color: "#e2e8f0", label: "Normal" };
  const t = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const low = [14, 165, 233];
  const mid = [248, 250, 252];
  const high = [239, 68, 68];
  const blend = (a: number[], b: number[], t2: number) =>
    a.map((v, i) => Math.round(v + (b[i] - v) * t2));
  const rgb =
    t <= 0.5 ? blend(low, mid, t * 2) : blend(mid, high, (t - 0.5) * 2);
  const color = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  const label = t < 0.33 ? "Low" : t > 0.66 ? "High" : "Normal";
  return { color, label };
};

/**
 * Build a MapLibre filter that shows only the selected region's features.
 * Returns null when nothing is selected (= show all).
 */
const buildRegionFilter = (
  selectedRegion: SelectedRegion | undefined,
): ExpressionSpecification | null => {
  if (!selectedRegion) return null;
  if (selectedRegion.level === "district") {
    return ["==", ["get", "district_id"], selectedRegion.code ?? ""];
  }
  if (selectedRegion.level === "province") {
    return ["==", ["get", "province_id"], selectedRegion.code ?? ""];
  }
  return null;
};

type SpatialModuleProps = {
  variableId: string;
  variableName: string;
  variableUnit?: string;
  targetDate?: string;
  snapshots?: DistrictSnapshotResponse;
  snapshotsLoading?: boolean;
  snapshotsError?: string | null;
  fullBleed?: boolean;
  highlightDistrictId?: string;
  showHeader?: boolean;
  onOpenModal?: (districtId: string) => void;
  showDensityLayer?: boolean;
  onMapReady?: (map: maplibregl.Map) => void;
  onVectorDataReady?: (data: SpatialVectorExportData | undefined) => void;
  selectedProvinceId?: string;
  selectedDistrictId?: string;
};

export type SpatialVectorExportData = {
  featureCollection: GeoJSONFeatureCollection;
  selectedRegion?: SelectedRegion;
};

/**
 * Population density color scale
 * Pakistan district densities range from ~2/km² (Chagai) to ~24,000/km² (Lahore city)
 * Using a logarithmic-ish scale for better visual distribution
 */
const colorForDensity = (density: number): { color: string; label: string } => {
  // Density categories (people per km²)
  if (density < 50) return { color: "#f1f5f9", label: "Very Low (<50)" };
  if (density < 150) return { color: "#bfdbfe", label: "Low (50-150)" };
  if (density < 300) return { color: "#60a5fa", label: "Moderate (150-300)" };
  if (density < 500) return { color: "#3b82f6", label: "Medium (300-500)" };
  if (density < 1000) return { color: "#2563eb", label: "High (500-1k)" };
  if (density < 3000) return { color: "#1d4ed8", label: "Very High (1k-3k)" };
  return { color: "#1e3a8a", label: "Extreme (>3k)" };
};

export type SpatialLegend =
  | { type: "classes"; items: Array<{ color: string; label: string }> }
  | {
      type: "gradient";
      min: number;
      max: number;
      colors: [string, string, string];
    };

export const getSpatialLegend = (
  variableId: string,
  min: number | undefined,
  max: number | undefined,
  showDensityLayer: boolean,
): SpatialLegend => {
  if (showDensityLayer) {
    return {
      type: "classes",
      items: [
        { color: "#f1f5f9", label: "Very low (<50)" },
        { color: "#bfdbfe", label: "Low (50-150)" },
        { color: "#60a5fa", label: "Moderate (150-300)" },
        { color: "#3b82f6", label: "Medium (300-500)" },
        { color: "#2563eb", label: "High (500-1k)" },
        { color: "#1d4ed8", label: "Very high (1k-3k)" },
        { color: "#1e3a8a", label: "Extreme (>3k)" },
      ],
    };
  }

  if (variableId.startsWith("spi") || variableId.startsWith("spei")) {
    return {
      type: "classes",
      items: [
        { color: "#8B0000", label: "Extreme dry (≤ -2)" },
        { color: "#DC143C", label: "Severe dry (-2 to -1.5)" },
        { color: "#FF4500", label: "Moderate dry (-1.5 to -1)" },
        { color: "#FF8C00", label: "Mild dry (-1 to -0.5)" },
        { color: "#D3D3D3", label: "Normal (-0.5 to 0.5)" },
        { color: "#87CEEB", label: "Mild wet (0.5 to 1)" },
        { color: "#4169E1", label: "Moderate wet (1 to 1.5)" },
        { color: "#0000CD", label: "Very wet (1.5 to 2)" },
        { color: "#000080", label: "Extreme wet (≥ 2)" },
      ],
    };
  }

  if (variableId === "ndvi") {
    return {
      type: "classes",
      items: [
        { color: "#4A90E2", label: "Water / no vegetation" },
        { color: "#A0522D", label: "Bare soil" },
        { color: "#FFD700", label: "Sparse vegetation" },
        { color: "#90EE90", label: "Moderate vegetation" },
        { color: "#228B22", label: "Dense vegetation" },
        { color: "#006400", label: "Very dense vegetation" },
      ],
    };
  }

  if (min === undefined || max === undefined) {
    return {
      type: "classes",
      items: [{ color: NO_DATA_COLOR, label: "No data available" }],
    };
  }

  const scale = FIXED_COLOR_SCALES[variableId];
  if (!scale && variableId !== "precipitation" && variableId !== "total_precipitation" && min === max) {
    return {
      type: "classes",
      items: [{ color: "#e2e8f0", label: "No variation" }],
    };
  }

  const toCssColor = ([red, green, blue]: number[]) =>
    `rgb(${red}, ${green}, ${blue})`;
  const colors: [string, string, string] = scale
    ? [
        toCssColor(scale.colors[0]),
        toCssColor(scale.colors[1]),
        toCssColor(scale.colors[2]),
      ]
    : variableId === "precipitation" || variableId === "total_precipitation"
      ? ["#7dd3fc", "#2563eb", "#312e81"]
      : ["#0ea5e9", "#f8fafc", "#ef4444"];

  return {
    type: "gradient",
    min: scale?.min ?? (variableId === "precipitation" || variableId === "total_precipitation" ? 0 : min),
    max: scale?.max ?? (variableId === "precipitation" || variableId === "total_precipitation" ? Math.max(1, max) : max),
    colors,
  };
};

export const SpatialModule = ({
  variableId,
  variableName,
  variableUnit,
  targetDate,
  snapshots,
  snapshotsLoading,
  snapshotsError,
  fullBleed = false,
  highlightDistrictId,
  showHeader = true,
  onOpenModal,
  showDensityLayer = false,
  onMapReady,
  onVectorDataReady,
  selectedProvinceId,
  selectedDistrictId,
}: SpatialModuleProps) => {
  const mapContainer = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [districtCard, setDistrictCard] = useState<{
    districtId: string;
    name: string;
    province: string;
    metricName: string;
    unit?: string;
    value?: number;
    label?: string;
    date: string;
    population?: number;
    areaSqkm?: number;
    density: number | null;
  } | null>(null);
  const variableNameRef = useRef(variableName);
  const variableUnitRef = useRef(variableUnit);
  const onOpenModalRef = useRef(onOpenModal);
  const onMapReadyRef = useRef(onMapReady);
  const onVectorDataReadyRef = useRef(onVectorDataReady);
  const [mapReady, setMapReady] = useState(false);
  const [mapInitError, setMapInitError] = useState<string | null>(null);
  const [styleVersion, setStyleVersion] = useState(0);
  const [legendOpen, setLegendOpen] = useState(true);
  const [activeBasemap, setActiveBasemap] = useState<BasemapOption>(DEFAULT_BASEMAP);
  const [basemapMenuOpen, setBasemapMenuOpen] = useState(false);
  const needsLayerRebuild = useRef(false);
  const isInitialBasemap = useRef(true);
  const [hoverInfo, setHoverInfo] = useState<{
    x: number;
    y: number;
    name: string;
    value?: number;
    date?: string;
    label?: string;
    districtId?: string;
    provinceName?: string;
    population?: number;
    areaSqkm?: number;
    density?: number;
  } | null>(null);
  const { data, loading, error } = useDistrictGeoJSON();
  const { selectedRegion, setSelectedRegion, setActiveProvince } = useDashboardStore(
    (state) => ({
      selectedRegion: state.selectedRegion,
      setSelectedRegion: state.setSelectedRegion,
      setActiveProvince: state.setActiveProvince,
    }),
  );

  // Demographics data (population, area) from 2023 Census
  const demographicsRef = useRef<DemographicsData | null>(null);
  useEffect(() => {
    fetchDemographicsData()
      .then((data) => {
        demographicsRef.current = data;
      })
      .catch((err) => {
        console.warn("Failed to load demographics data:", err);
      });
  }, []);

  const nationalBounds = useMemo(() => {
    if (!data) return null;
    const bounds = new maplibregl.LngLatBounds();
    data.features.forEach((feature) =>
      extendBounds(bounds, (feature.geometry as any)?.coordinates),
    );
    return bounds.isEmpty() ? null : bounds;
  }, [data]);

  const mergedBoundaries = useMemo(
    () => buildMergedBoundaries(data as GeoJSONFeatureCollection | undefined),
    [data],
  );

  useEffect(() => {
    variableNameRef.current = variableName;
    variableUnitRef.current = variableUnit;
    onOpenModalRef.current = onOpenModal;
    onMapReadyRef.current = onMapReady;
    onVectorDataReadyRef.current = onVectorDataReady;
  }, [variableName, variableUnit, onOpenModal, onMapReady, onVectorDataReady]);

  // Unified region selection (favors props over store)
  const resolvedRegion = useMemo(() => {
    if (selectedDistrictId) {
      return { level: "district" as const, code: selectedDistrictId, name: "" };
    }
    if (selectedProvinceId) {
      return { level: "province" as const, code: selectedProvinceId, name: "" };
    }
    return selectedRegion;
  }, [selectedRegion, selectedProvinceId, selectedDistrictId]);

  const choroplethStats = useMemo(() => {
    if (!snapshots?.snapshots.length) return undefined;
    const values = snapshots.snapshots
      .map((item) => {
        if (typeof item.value === "number") return item.value;
        if (typeof item.value === "string") {
          const parsed = Number(item.value);
          return Number.isFinite(parsed) ? parsed : undefined;
        }
        return undefined;
      })
      .filter((value): value is number => typeof value === "number");
    if (values.length === 0) return undefined;
    return {
      min: Math.min(...values),
      max: Math.max(...values),
    };
  }, [snapshots]);

  const enrichedGeoJSON = useMemo(() => {
    if (!data) return undefined;

    // When density layer is active, use demographics data for coloring
    if (showDensityLayer) {
      const demographics = demographicsRef.current?.districts ?? {};
      return {
        ...data,
        features: data.features.map((feature) => {
          const districtId = feature.properties?.district_id;
          const demo = districtId ? demographics[String(districtId)] : undefined;
          const population = demo?.population;
          const areaSqkm = demo?.area_sqkm;
          const density = population && areaSqkm ? population / areaSqkm : undefined;
          const colorMeta = typeof density === "number"
            ? colorForDensity(density)
            : { color: NO_DATA_COLOR, label: "No data" };
          return {
            ...feature,
            properties: {
              ...feature.properties,
              metric_value: density ?? null,
              metric_date: null,
              metric_color: colorMeta.color,
              metric_label: colorMeta.label,
            },
          };
        }),
      };
    }

    if (!snapshots?.snapshots.length) {
      return {
        ...data,
        features: data.features.map((feature) => ({
          ...feature,
          properties: {
            ...feature.properties,
            metric_value: null,
            metric_date: null,
            metric_color: NO_DATA_COLOR,
            metric_label: "No data",
          },
        })),
      };
    }
    const valueMap = new Map(
      snapshots.snapshots.map((item) => [String(item.district_id), item]),
    );
    return {
      ...data,
      features: data.features.map((feature) => {
        const districtId = feature.properties?.district_id;
        const dataId = feature.properties?.data_id;
        const snapshot =
          (districtId != null ? valueMap.get(String(districtId)) : undefined) ??
          (dataId != null ? valueMap.get(String(dataId)) : undefined);
        let rawValue: number | undefined;
        if (typeof snapshot?.value === "number") {
          rawValue = snapshot.value;
        } else if (typeof snapshot?.value === "string") {
          const parsed = Number(snapshot.value);
          rawValue = Number.isFinite(parsed) ? parsed : undefined;
        }
        const isIndex = variableId.startsWith("spi") || variableId.startsWith("spei");
        const isNdvi = variableId === "ndvi";
        const colorMeta =
          typeof rawValue === "number" && choroplethStats
            ? isIndex
              ? colorForIndex(rawValue)
              : isNdvi
                ? getNdviColor(rawValue)
                : colorForFixedScale(variableId, rawValue, choroplethStats.min, choroplethStats.max)
            : { color: NO_DATA_COLOR, label: "No data" };
        return {
          ...feature,
          properties: {
            ...feature.properties,
            metric_value: rawValue ?? null,
            metric_date: snapshot?.date ?? null,
            metric_color: colorMeta.color,
            metric_label: colorMeta.label,
          },
        };
      }),
    };
  }, [data, snapshots, variableId, choroplethStats, showDensityLayer]);

  useEffect(() => {
    onVectorDataReadyRef.current?.(
      enrichedGeoJSON
        ? {
            featureCollection: enrichedGeoJSON as GeoJSONFeatureCollection,
            selectedRegion: resolvedRegion,
          }
        : undefined,
    );
  }, [enrichedGeoJSON, resolvedRegion]);

  // State references securely available outside react closure mechanics (Watcher/Transitions)
  const latestDataRef = useRef<{
    enrichedGeoJSON?: object;
    mergedBoundaries?: object;
    selectedRegion?: SelectedRegion;
  }>({});
  const geoVersionRef = useRef(0);
  const appliedGeoVersionRef = useRef(-1);
  const seenGeoRef = useRef<object | undefined>(undefined);
  if (seenGeoRef.current !== enrichedGeoJSON) {
    seenGeoRef.current = enrichedGeoJSON;
    geoVersionRef.current += 1;
  }
  latestDataRef.current = { enrichedGeoJSON, mergedBoundaries, selectedRegion: resolvedRegion };

  useEffect(() => {
    latestDataRef.current = { enrichedGeoJSON, mergedBoundaries, selectedRegion: resolvedRegion };
  }, [enrichedGeoJSON, mergedBoundaries, resolvedRegion]);

  useEffect(() => {
    popupRef.current?.remove();
    popupRef.current = null;
    setHoverInfo(null);
  }, [variableId, targetDate, snapshots?.latest_date, snapshots?.count]);

  // Close basemap menu on outside click
  useEffect(() => {
    if (!basemapMenuOpen) return;
    const handleClick = () => setBasemapMenuOpen(false);
    const timer = setTimeout(() => document.addEventListener("click", handleClick), 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("click", handleClick);
    };
  }, [basemapMenuOpen]);

  // Handle basemap change
  useEffect(() => {
    if (isInitialBasemap.current) {
      isInitialBasemap.current = false;
      return;
    }
    if (!mapRef.current || !mapReady) return;
    const map = mapRef.current;

    if (activeBasemap.id === "imagery") {
      map.setStyle({
        version: 8,
        sources: {
          "imagery-tiles": {
            type: "raster",
            tiles: [activeBasemap.url],
            tileSize: 256,
            attribution: "Esri, Maxar, Earthstar Geographics",
          },
        },
        layers: [{ id: "imagery-layer", type: "raster", source: "imagery-tiles" }],
      });
    } else if (activeBasemap.id === "topographic") {
      map.setStyle({
        version: 8,
        sources: {
          "topographic-tiles": {
            type: "raster",
            tiles: [activeBasemap.url],
            tileSize: 256,
            attribution: "© OpenTopoMap (CC-BY-SA)",
          },
        },
        layers: [{ id: "topographic-layer", type: "raster", source: "topographic-tiles" }],
      });
    } else {
      map.setStyle(activeBasemap.url);
    }
  }, [activeBasemap]);

  // Clean application of filters across any layer/state
  const applyFilters = (map: maplibregl.Map, region: SelectedRegion | undefined) => {
    // Determine the 'Context' filter — for thematic maps, we often want to see neighbors
    // If a province is selected (explicitly or implicitly via a district), show all districts in that province.
    let contextFilter: ExpressionSpecification | null = null;
    
    // Check props or resolved region for province context
    const effectiveProvinceId = selectedProvinceId || 
      (region?.level === "district" ? 
        (data?.features.find(f => String(f.properties?.district_id) === region.code)?.properties?.province_id) 
        : region?.level === "province" ? region.code : null);

    if (effectiveProvinceId) {
      contextFilter = ["==", ["get", "province_id"], String(effectiveProvinceId)];
    }

    // Fill layer uses context filter (show the whole area)
    if (map.getLayer(FILL_LAYER_ID)) {
      map.setFilter(FILL_LAYER_ID, contextFilter);
    }

    if (map.getLayer(PAK_BOUNDARY_LAYER)) {
      map.setLayoutProperty(PAK_BOUNDARY_LAYER, "visibility", !effectiveProvinceId ? "visible" : "none");
    }

    const regionFilter = buildRegionFilter(region);
    
    if (map.getLayer(OUTLINE_LAYER_ID)) {
      const selectedCode = region?.level === "district" ? region.code ?? "" : "";
      const outlineFilter = contextFilter ?? (region?.level === "district" ? regionFilter : null);
      if (outlineFilter) {
        map.setLayoutProperty(OUTLINE_LAYER_ID, "visibility", "visible");
        map.setFilter(OUTLINE_LAYER_ID, outlineFilter);
        map.setPaintProperty(OUTLINE_LAYER_ID, "line-color", [
          "case",
          ["==", ["get", "district_id"], selectedCode],
          "#f97316",
          "#1e293b",
        ]);
        map.setPaintProperty(OUTLINE_LAYER_ID, "line-opacity", [
          "case",
          ["==", ["get", "district_id"], selectedCode],
          1,
          0.7,
        ]);
        map.setPaintProperty(OUTLINE_LAYER_ID, "line-width", [
          "case",
          ["==", ["get", "district_id"], selectedCode],
          3.5,
          1.1,
        ]);
      } else {
        map.setLayoutProperty(OUTLINE_LAYER_ID, "visibility", "none");
      }
    }

    const noMatchBoundary: ExpressionSpecification = ["==", ["get", "province_id"], ""];
    let selectionBorderFilter: ExpressionSpecification = noMatchBoundary;
    let selectionBorderLayerIds = [SELECTION_GLOW_ID, HIGHLIGHT_LAYER_ID];
    
    if (region?.level === "province") {
      selectionBorderFilter = [
        "all",
        ["==", ["get", "boundary_type"], "province"],
        ["==", ["get", "province_id"], region.code ?? ""],
      ];
    } else if (region?.level === "district") {
      selectionBorderLayerIds = [];
    }

    for (const layerId of selectionBorderLayerIds) {
      if (map.getLayer(layerId)) map.setFilter(layerId, selectionBorderFilter);
    }

    if (region?.level === "province") {
      if (map.getLayer(SELECTION_GLOW_ID)) {
        map.setPaintProperty(SELECTION_GLOW_ID, "line-color", "#ffffff");
        map.setPaintProperty(SELECTION_GLOW_ID, "line-width", 7);
        map.setPaintProperty(SELECTION_GLOW_ID, "line-opacity", 0.95);
        map.setPaintProperty(SELECTION_GLOW_ID, "line-blur", 0);
      }
      if (map.getLayer(HIGHLIGHT_LAYER_ID)) {
        map.setPaintProperty(HIGHLIGHT_LAYER_ID, "line-color", "#f97316");
        map.setPaintProperty(HIGHLIGHT_LAYER_ID, "line-width", 3);
        map.setPaintProperty(HIGHLIGHT_LAYER_ID, "line-opacity", 1);
      }
    } else {
      if (map.getLayer(SELECTION_GLOW_ID)) {
        map.setPaintProperty(SELECTION_GLOW_ID, "line-color", "#6366f1");
        map.setPaintProperty(SELECTION_GLOW_ID, "line-width", 5);
        map.setPaintProperty(SELECTION_GLOW_ID, "line-opacity", 0.18);
        map.setPaintProperty(SELECTION_GLOW_ID, "line-blur", 4);
      }
      if (map.getLayer(HIGHLIGHT_LAYER_ID)) {
        map.setPaintProperty(HIGHLIGHT_LAYER_ID, "line-color", "#6366f1");
        map.setPaintProperty(HIGHLIGHT_LAYER_ID, "line-width", 1.6);
        map.setPaintProperty(HIGHLIGHT_LAYER_ID, "line-opacity", 0.6);
      }
    }
    
    if (region?.level === "district") {
      for (const layerId of [SELECTION_GLOW_ID, HIGHLIGHT_LAYER_ID]) {
        if (map.getLayer(layerId)) map.setFilter(layerId, noMatchBoundary);
      }
    }
  };

  // Safe injector
  const injectCustomLayers = (map: maplibregl.Map) => {
    const { enrichedGeoJSON, mergedBoundaries, selectedRegion } = latestDataRef.current;
    if (!enrichedGeoJSON || !mergedBoundaries) return;

    if (!map.getSource(SOURCE_ID)) {
      map.addSource(SOURCE_ID, {
        type: "geojson",
        data: enrichedGeoJSON as GeoJSONFeatureCollection,
        promoteId: "district_id",
      });
    }
    if (!map.getSource(PAK_BOUNDARY_SOURCE)) {
      map.addSource(PAK_BOUNDARY_SOURCE, {
        type: "geojson",
        data: mergedBoundaries as GeoJSONFeatureCollection,
      });
    }

    if (!map.getLayer(PAK_BOUNDARY_LAYER)) {
      map.addLayer({
        id: PAK_BOUNDARY_LAYER,
        type: "line",
        source: PAK_BOUNDARY_SOURCE,
        filter: ["==", ["get", "boundary_type"], "national"],
        paint: { "line-color": "#000000", "line-width": 1.2, "line-opacity": 0.45 },
      });
    }

    if (!map.getLayer(FILL_LAYER_ID)) {
      map.addLayer({
        id: FILL_LAYER_ID,
        type: "fill",
        source: SOURCE_ID,
        paint: {
          "fill-color": ["get", "metric_color"] as ExpressionSpecification,
          "fill-opacity": 0.85,
        },
      });
    }

    if (!map.getLayer(OUTLINE_LAYER_ID)) {
      map.addLayer({
        id: OUTLINE_LAYER_ID,
        type: "line",
        source: SOURCE_ID,
        paint: { "line-color": "#334155", "line-width": 0.6, "line-opacity": 0.3 },
        layout: { visibility: "none" },
      });
    }

    if (!map.getLayer(CHART_HIGHLIGHT_LAYER_ID)) {
      map.addLayer({
        id: CHART_HIGHLIGHT_LAYER_ID,
        type: "line",
        source: SOURCE_ID,
        paint: {
          "line-color": "#fbbf24",
          "line-width": 3,
          "line-offset": 1,
          "line-opacity": ["case", ["==", ["get", "district_id"], highlightDistrictId || ""], 1, 0],
        },
      });
    }

    if (!map.getLayer(SELECTION_GLOW_ID)) {
      map.addLayer({
        id: SELECTION_GLOW_ID,
        type: "line",
        source: PAK_BOUNDARY_SOURCE,
        paint: { "line-color": "#6366f1", "line-width": 5, "line-opacity": 0.18, "line-blur": 4 },
        filter: ["==", "province_id", ""],
      });
    }

    if (!map.getLayer(HIGHLIGHT_LAYER_ID)) {
      map.addLayer({
        id: HIGHLIGHT_LAYER_ID,
        type: "line",
        source: PAK_BOUNDARY_SOURCE,
        paint: { "line-color": "#6366f1", "line-width": 1.6, "line-opacity": 0.6 },
        filter: ["==", "province_id", ""],
      });
    }

    applyFilters(map, selectedRegion);
  };

  useEffect(() => {
    if (mapRef.current || !mapContainer.current) return;

    try {
      const map = new maplibregl.Map({
        container: mapContainer.current,
        style: activeBasemap.url,
        center: [69.3, 30.6],
        zoom: 5.2,
        preserveDrawingBuffer: true,
      });
      const resizeObserver = new ResizeObserver(() => {
        const container = mapContainer.current;
        if (container && container.clientWidth > 0 && container.clientHeight > 0) {
          map.resize();
        }
      });
      resizeObserver.observe(mapContainer.current);
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
      map.on("load", () => {
        map.resize();
        setMapReady(true);
        setMapInitError(null);
        onMapReadyRef.current?.(map);
      });

      // The resilient watcher: Maplibre events for style transitions are notoriously unreliable.
      // Instead, actively monitor and aggressively restore thematic layers if maplibre's engine dumps them during a basemap transition.
      const watcher = setInterval(() => {
        if (!map.isStyleLoaded()) return;
        const missingLayers = !map.getSource(SOURCE_ID) || !map.getLayer(FILL_LAYER_ID);
        if (missingLayers) {
          injectCustomLayers(map);
        }
        const latest = latestDataRef.current;
        const version = geoVersionRef.current;
        if (!latest.enrichedGeoJSON || appliedGeoVersionRef.current === version) return;
        const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
        if (!source) return;
        source.setData(latest.enrichedGeoJSON as GeoJSONFeatureCollection);
        const boundsSource = map.getSource(PAK_BOUNDARY_SOURCE) as maplibregl.GeoJSONSource | undefined;
        if (boundsSource && latest.mergedBoundaries) {
          boundsSource.setData(latest.mergedBoundaries as GeoJSONFeatureCollection);
        }
        appliedGeoVersionRef.current = version;
      }, 200);

      mapRef.current = map;

      return () => {
        clearInterval(watcher);
        resizeObserver.disconnect();
        popupRef.current?.remove();
        map.remove();
        mapRef.current = null;
      };
    } catch (error) {
      console.error("Spatial map failed to initialize.", error);
      setMapInitError(
        "Map rendering is unavailable in this browser because WebGL is disabled or unsupported. Please open the app in a standard desktop browser with hardware acceleration enabled.",
      );
      return undefined;
    }
  }, [setSelectedRegion, setActiveProvince]);



  // Apply choropleth colors once the style is ready. A load that arrives
  // while the style is still settling used to be dropped, so the default
  // measure stayed grey until the user changed the dropdown.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !enrichedGeoJSON) return;
    const map = mapRef.current;
    let cancelled = false;

    const apply = () => {
      if (cancelled || !map.isStyleLoaded()) return false;

      const existingSource = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existingSource) {
        existingSource.setData(enrichedGeoJSON as GeoJSONFeatureCollection);
        const boundsSource = map.getSource(PAK_BOUNDARY_SOURCE) as maplibregl.GeoJSONSource | undefined;
        if (boundsSource && mergedBoundaries) {
          boundsSource.setData(mergedBoundaries as GeoJSONFeatureCollection);
        }
      } else {
        injectCustomLayers(map);
      }

      if (map.getLayer(CHART_HIGHLIGHT_LAYER_ID)) {
        map.setPaintProperty(CHART_HIGHLIGHT_LAYER_ID, "line-opacity", [
          "case",
          ["==", ["get", "district_id"], highlightDistrictId || ""],
          1,
          0,
        ]);
      }

      applyFilters(map, resolvedRegion);
      appliedGeoVersionRef.current = geoVersionRef.current;
      return true;
    };

    if (apply()) {
      return () => {
        cancelled = true;
      };
    }

    const retry = () => {
      if (apply()) map.off("idle", retry);
    };
    map.on("idle", retry);
    return () => {
      cancelled = true;
      map.off("idle", retry);
    };
  }, [enrichedGeoJSON, mapReady, resolvedRegion, choroplethStats, variableId, mergedBoundaries, highlightDistrictId]);

  // Handle bounds shifting separately (Zoom-to-region logic)
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const performZoom = (duration = 700) => {
      // If we have a specific region to zoom to
      if (resolvedRegion && resolvedRegion.code) {
        if (!enrichedGeoJSON) return;
        
        const bounds = new maplibregl.LngLatBounds();
        const features = (enrichedGeoJSON as any).features;
        let found = false;

        const selectedFeature = features.find((f: any) => {
          const props = f.properties || {};
          return resolvedRegion.level === "district"
            ? String(props.district_id) === String(resolvedRegion.code)
            : String(props.province_id) === String(resolvedRegion.code);
        });
        const provinceId = selectedFeature?.properties?.province_id;

        features.forEach((f: any) => {
          const props = f.properties || {};
          const inView = resolvedRegion.level === "district"
            ? provinceId != null && String(props.province_id) === String(provinceId)
            : String(props.province_id) === String(resolvedRegion.code);

          if (inView && f.geometry?.coordinates) {
            extendBounds(bounds, f.geometry.coordinates);
            found = true;
          }
        });
        
        if (found && !bounds.isEmpty()) {
          map.fitBounds(bounds, { 
            padding: { top: 36, right: 36, bottom: 88, left: 36 },
            duration,
            maxZoom: 8,
          });
          return;
        }
      }

      // Fill the map window with Pakistan. A short wide canvas used to cap this
      // at zoom 5.2, which left the districts too small to read.
      if (nationalBounds) {
        map.fitBounds(nationalBounds, {
          padding: { top: 36, right: 36, bottom: 88, left: 36 },
          duration,
        });
      }
    };

    performZoom();

    const container = map.getContainer();
    let frame = 0;
    let lastW = 0;
    let lastH = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const width = container.clientWidth;
        const height = container.clientHeight;
        if (width < 20 || height < 20) return;
        if (Math.abs(width - lastW) < 8 && Math.abs(height - lastH) < 8) return;
        lastW = width;
        lastH = height;
        map.resize();
        performZoom(0);
      });
    });
    observer.observe(container);

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [mapReady, nationalBounds, resolvedRegion, enrichedGeoJSON]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const clickHandler = (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      const props: any = feature?.properties ?? {};
      const districtId = props.district_id ? String(props.district_id) : undefined;
      const dataId =
        props.data_id != null && String(props.data_id) !== "" && String(props.data_id) !== "null"
          ? String(props.data_id)
          : undefined;
      const provinceId = props.province_id ? String(props.province_id) : undefined;
      const provinceName = props.province_name ? String(props.province_name) : undefined;

      if (districtId) {
        if (provinceId) {
          setActiveProvince(provinceId, provinceName);
        }
        setSelectedRegion({
          level: "district",
          code: districtId,
          name: String(props.district_name ?? "District"),
          data_id: dataId,
        });

        const value =
          typeof props.metric_value === "number"
            ? props.metric_value
            : typeof props.metric_value === "string"
              ? Number(props.metric_value)
              : undefined;
        const label = props.metric_label as string | undefined;
        const date = props.metric_date ? new Date(props.metric_date).toLocaleDateString() : "—";
        
        if (popupRef.current) {
          popupRef.current.remove();
          popupRef.current = null;
        }

        const demographics = demographicsRef.current?.districts?.[String(districtId)];
        const population = demographics?.population;
        const areaSqkm = demographics?.area_sqkm;
        const density = population && areaSqkm ? Math.round(population / areaSqkm) : null;

        setDistrictCard({
          districtId: String(districtId),
          name: String(props.district_name ?? "District"),
          province: provinceName ?? "Pakistan",
          metricName: variableNameRef.current ?? "Value",
          unit: variableUnitRef.current,
          value: typeof value === "number" && Number.isFinite(value) ? value : undefined,
          label,
          date,
          population,
          areaSqkm,
          density,
        });
      }
    };

    // Remove existing listener and add new one
    map.off("click", FILL_LAYER_ID, clickHandler as any);
    map.on("click", FILL_LAYER_ID, clickHandler);

    return () => {
      map.off("click", FILL_LAYER_ID, clickHandler as any);
    };
  }, [mapReady, setSelectedRegion, setActiveProvince]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const handleMove = (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      if (!feature) {
        setHoverInfo(null);
        return;
      }
      const props: any = feature.properties ?? {};
      setHoverInfo({
        x: event.point.x,
        y: event.point.y,
        name: props.district_name ?? "District",
      });
    };
    const handleLeave = () => setHoverInfo(null);
    map.on("mousemove", FILL_LAYER_ID, handleMove);
    map.on("mouseleave", FILL_LAYER_ID, handleLeave);
    return () => {
      map.off("mousemove", FILL_LAYER_ID, handleMove);
      map.off("mouseleave", FILL_LAYER_ID, handleLeave);
    };
  }, [mapReady]);

  const latestLabel =
    snapshots?.resolved_date ??
    snapshots?.latest_date ??
    snapshots?.snapshots?.find((snap) => snap.date)?.date ??
    "";
  const requestedLabel = snapshots?.requested_date ?? targetDate ?? "";
  const hasRequested = Boolean(requestedLabel);
  const showResolved = Boolean(requestedLabel && latestLabel && requestedLabel !== latestLabel);

  const isIndex = variableId.startsWith("spi") || variableId.startsWith("spei");

  return (
    <section
      className={fullBleed ? "spatial-module spatial-module--full" : "module-card spatial-module"}
    >
      {showHeader ? (
        <header
          className={
            fullBleed ? "spatial-module__header spatial-module__header--inline" : "module-card__header"
          }
        >
        <div>
          <p className="module-card__eyebrow">Spatial intelligence</p>
          <h3>{variableName}</h3>
          <p className="module-card__meta">
              {snapshots?.count ?? 0} districts •{" "}
              {hasRequested
                ? `requested ${requestedLabel}${showResolved ? ` · using ${latestLabel}` : ""}`
                : latestLabel
                  ? `latest ${latestLabel}`
                  : "awaiting data"}
          </p>
        </div>
        <button
          type="button"
          className="button-secondary"
          onClick={() => setLegendOpen((value) => !value)}
        >
          {legendOpen ? "Hide legend" : "Show legend"}
        </button>
      </header>
      ) : (
        // Legend toggle button when header is hidden
        <div className="absolute top-3 left-3 z-10">
          <button
            type="button"
            className="flex h-8 items-center gap-1.5 rounded-lg border border-gray-300/60 bg-white/90 px-2.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-sm transition-colors hover:bg-white dark:border-slate-700/60 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800"
            onClick={() => setLegendOpen((value) => !value)}
          >
            <span>{legendOpen ? "Hide" : "Show"} Legend</span>
          </button>
        </div>
      )}
      <div className="spatial-module__map" ref={mapContainer}>
        {mapInitError && <p className="spatial-module__status spatial-module__status--error">{mapInitError}</p>}
        {loading && <p className="spatial-module__status">Loading map…</p>}
        {error && <p className="spatial-module__status">{error}</p>}
        {snapshotsLoading && (
          <p className="spatial-module__status">Updating choropleth…</p>
        )}
        {snapshotsError && (
          <p className="spatial-module__status">{snapshotsError}</p>
        )}

        {/* Basemap switcher */}
        <div className="absolute top-3 right-3 z-10">
          <button
            type="button"
            onClick={() => setBasemapMenuOpen((v) => !v)}
            className="flex h-8 items-center rounded-lg border border-gray-300/60 bg-white/90 px-3 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-sm transition-colors hover:bg-white dark:border-slate-700/60 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {activeBasemap.label}
          </button>

          {basemapMenuOpen && (
            <div className="absolute right-0 mt-1.5 w-40 overflow-hidden rounded-lg border border-gray-200/70 bg-white/95 shadow-lg backdrop-blur-sm dark:border-slate-700/60 dark:bg-slate-900/95">
              {BASEMAPS.map((bm) => (
                <button
                  key={bm.id}
                  type="button"
                  onClick={() => {
                    setActiveBasemap(bm);
                    setBasemapMenuOpen(false);
                  }}
                  className={[
                    "block w-full px-3 py-2 text-left text-xs font-medium transition-colors",
                    bm.id === activeBasemap.id
                      ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300"
                      : "text-gray-700 hover:bg-gray-50 dark:text-slate-300 dark:hover:bg-slate-800/70",
                  ].join(" ")}
                >
                  {bm.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {hoverInfo && (
          <div
            className="spatial-module__tooltip"
            style={{ left: hoverInfo.x + 12, top: hoverInfo.y + 12 }}
          >
            <p className="spatial-module__tooltip-title">{hoverInfo.name}</p>
          </div>
        )}
        {legendOpen && !showDensityLayer && choroplethStats && (
          <MapLegend
            variable={variableId}
            min={choroplethStats.min}
            max={choroplethStats.max}
            districtCount={snapshots?.count ?? 0}
          />
        )}
        {legendOpen && showDensityLayer && (
          <div className="absolute bottom-6 left-6 z-10 w-72 overflow-hidden rounded-lg bg-white/95 shadow-lg dark:bg-slate-950/95 dark:border-slate-800">
            <div className="px-4 py-3">
              <span className="mb-3 block text-sm font-semibold text-gray-800 dark:text-slate-100">
                POPULATION DENSITY (per km²)
              </span>
              <div className="space-y-1.5">
                {[
                  { color: "#f1f5f9", label: "Very Low (<50)" },
                  { color: "#bfdbfe", label: "Low (50-150)" },
                  { color: "#60a5fa", label: "Moderate (150-300)" },
                  { color: "#3b82f6", label: "Medium (300-500)" },
                  { color: "#2563eb", label: "High (500-1k)" },
                  { color: "#1e3a8a", label: "Very High (1k-3k)" },
                  { color: "#1e293b", label: "Extreme (>3k)" },
                ].map((item) => (
                  <div key={item.label} className="flex items-center text-xs text-gray-700 dark:text-slate-300">
                    <div
                      className="mr-2 h-3 w-4 flex-shrink-0 rounded"
                      style={{ backgroundColor: item.color }}
                    />
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[10px] text-gray-500 dark:text-slate-400">
                Source: Pakistan Census 2023
              </p>
            </div>
          </div>
        )}
      </div>
      {districtCard ? (
        <div className="spatial-district-card" role="dialog" aria-label={`${districtCard.name} details`}>
          <div className="spatial-popup">
            <div className="spatial-popup__header">
              <div>
                <div className="spatial-popup__title">{districtCard.name}</div>
                <div className="spatial-popup__subtitle">{districtCard.province}</div>
              </div>
              <button type="button" className="spatial-district-card__close" onClick={() => setDistrictCard(null)} aria-label="Close district details">
                ×
              </button>
            </div>
            <div className="spatial-popup__content">
              <div className="spatial-popup__metric">
                <div className="spatial-popup__metric-label">{districtCard.metricName}</div>
                <div className="spatial-popup__metric-value">
                  {typeof districtCard.value === "number" ? (
                    <>
                      <span className="spatial-popup__number">{districtCard.value.toFixed(2)}</span>
                      {districtCard.unit ? <span className="spatial-popup__unit">{districtCard.unit}</span> : null}
                    </>
                  ) : (
                    <span className="spatial-popup__no-data">No data</span>
                  )}
                </div>
              </div>
              <div className="spatial-popup__meta">
                <div className="spatial-popup__meta-item">
                  <span className="spatial-popup__meta-label">Class</span>
                  <span className="spatial-popup__meta-value">{districtCard.label ?? "—"}</span>
                </div>
                <div className="spatial-popup__meta-item">
                  <span className="spatial-popup__meta-label">Date</span>
                  <span className="spatial-popup__meta-value">{districtCard.date}</span>
                </div>
              </div>
              <div className="spatial-popup__divider" />
              <div className="spatial-popup__stats">
                <div className="spatial-popup__stat">
                  <div className="spatial-popup__stat-icon">👥</div>
                  <div className="spatial-popup__stat-content">
                    <div className="spatial-popup__stat-label">Population</div>
                    <div className="spatial-popup__stat-value">{districtCard.population ? districtCard.population.toLocaleString() : "—"}</div>
                  </div>
                </div>
                <div className="spatial-popup__stat">
                  <div className="spatial-popup__stat-icon">📏</div>
                  <div className="spatial-popup__stat-content">
                    <div className="spatial-popup__stat-label">Area</div>
                    <div className="spatial-popup__stat-value">{districtCard.areaSqkm ? `${districtCard.areaSqkm.toLocaleString()} km²` : "—"}</div>
                  </div>
                </div>
                <div className="spatial-popup__stat">
                  <div className="spatial-popup__stat-icon">📊</div>
                  <div className="spatial-popup__stat-content">
                    <div className="spatial-popup__stat-label">Density</div>
                    <div className="spatial-popup__stat-value">{districtCard.density ? `${districtCard.density}/km²` : "—"}</div>
                  </div>
                </div>
              </div>
            </div>
            <button
              className="spatial-popup__action"
              type="button"
              onClick={() => onOpenModalRef.current?.(districtCard.districtId)}
            >
              <span className="spatial-popup__action-icon">📈</span>
              <span className="spatial-popup__action-text">View time-series</span>
            </button>
          </div>
        </div>
      ) : null}
      {/* The full-bleed map fills a fixed, overflow-hidden frame. This panel is a
          normal-flow sibling, so mounting it there collapses the map canvas. */}
      {!fullBleed && resolvedRegion && (
        <SpatialStatsPanel
          selectedRegion={resolvedRegion}
          climateData={snapshots?.snapshots || []}
          onRegionChange={setSelectedRegion}
        />
      )}
    </section>
  );
};
