import { useEffect, useMemo, useRef, useState } from "react";
import { format, subMonths } from "date-fns";
import {
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Check, ChevronDown, MapPin, X, Users, Download } from "lucide-react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { ChartXAxisTick } from "../../components/charts/ChartXAxisTick";
import { DashboardShell } from "../../layout/DashboardShell";
import { useExploreState } from "../../hooks/useExploreState";
import { useSnapshotLayer } from "../../hooks/useSnapshotLayer";
import { useDashboardStore } from "../../state/dashboardStore";
import { fetchTimeSeries } from "../../services/exploreApi";
import type { TimeSeriesPoint } from "../../types/timeseries";
import type { ClimateIndexOption, VariableOption } from "../../types/timeseries";
import { getSpatialLegend, SpatialModule } from "../../components/dashboard/SpatialModule";
import type {
  SpatialLegend,
  SpatialVectorExportData,
} from "../../components/dashboard/SpatialModule";
import type { FeatureCollection as GeoJSONFeatureCollection } from "geojson";
import "./SpatialPage.css";

const VARIABLE_FALLBACK = "spi3";

type SpatialOption = {
  id: string;
  name: string;
  unit?: string;
  source?: string;
  kind: "variable" | "index";
};

type RangePreset = "6m" | "1y" | "2y" | "all";
type SelectOption = { value: string; label: string };

const toIsoDate = (value?: string) => {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().split("T")[0];
};

const concatenateBytes = (...chunks: Uint8Array[]) => {
  const result = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
};

const pdfSafeText = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/²/g, "2")
    .replace(/°/g, " deg ")
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/[\\()]/g, "\\$&");

const pdfColor = (color: string) => {
  const hexMatch = color.match(/^#([0-9a-f]{6})$/i);
  const rgbMatch = color.match(
    /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i,
  );
  const components = hexMatch
    ? [
        Number.parseInt(hexMatch[1].slice(0, 2), 16),
        Number.parseInt(hexMatch[1].slice(2, 4), 16),
        Number.parseInt(hexMatch[1].slice(4, 6), 16),
      ]
    : rgbMatch
      ? [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])]
      : [148, 163, 184];
  return components.map((value) => (value / 255).toFixed(3)).join(" ");
};

const featurePolygons = (feature: GeoJSONFeatureCollection["features"][number]) => {
  const geometry = feature.geometry;
  if (!geometry) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
};

type VectorPdfDetails = {
  data: SpatialVectorExportData;
  map: MapLibreMap;
  title: string;
  subtitle: string;
  source: string;
  generatedAt: string;
  legendTitle: string;
  legend: SpatialLegend;
};

const createVectorMapPdf = (details: VectorPdfDetails): Blob => {
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 36;
  const mapFrame = { x: 38, y: 158, width: pageWidth - 76, height: 568 };
  const region = details.data.selectedRegion;
  const selectedDistrict = details.data.featureCollection.features.find(
    (feature) =>
      region?.level === "district" &&
      String(feature.properties?.district_id ?? "") === region.code,
  );
  const provinceId =
    region?.level === "province"
      ? region.code
      : region?.level === "district"
        ? String(selectedDistrict?.properties?.province_id ?? "")
        : "";
  const allFeatures = details.data.featureCollection.features.filter((feature) => {
    if (!featurePolygons(feature).length) return false;
    if (!region || region.level === "national" || !provinceId) {
      return region?.level === "district"
        ? String(feature.properties?.district_id ?? "") === region.code
        : true;
    }
    return String(feature.properties?.province_id ?? "") === provinceId;
  });

  if (!allFeatures.length) {
    throw new Error("No vector boundary geometry is available for the selected map area.");
  }

  const projectedFeatures = allFeatures.map((feature) => ({
    feature,
    polygons: featurePolygons(feature).map((polygon) =>
      polygon.map((ring) =>
        ring.map((position) => details.map.project([position[0], position[1]])),
      ),
    ),
  }));
  const projectedPoints = projectedFeatures.flatMap(({ polygons }) =>
    polygons.flatMap((polygon) => polygon.flat()),
  );
  const projectedBounds = projectedPoints.reduce(
    (bounds, point) => ({
      minX: Math.min(bounds.minX, point.x),
      minY: Math.min(bounds.minY, point.y),
      maxX: Math.max(bounds.maxX, point.x),
      maxY: Math.max(bounds.maxY, point.y),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  );
  const projectedWidth = Math.max(1, projectedBounds.maxX - projectedBounds.minX);
  const projectedHeight = Math.max(1, projectedBounds.maxY - projectedBounds.minY);
  const mapPadding = 18;
  const mapScale = Math.min(
    (mapFrame.width - mapPadding * 2) / projectedWidth,
    (mapFrame.height - mapPadding * 2) / projectedHeight,
  );
  const mapWidth = projectedWidth * mapScale;
  const mapHeight = projectedHeight * mapScale;
  const mapOffsetX = mapFrame.x + (mapFrame.width - mapWidth) / 2;
  const mapOffsetY = mapFrame.y + (mapFrame.height - mapHeight) / 2;
  const projectPosition = (point: { x: number; y: number }) => ({
    x: mapOffsetX + (point.x - projectedBounds.minX) * mapScale,
    y: mapOffsetY + mapHeight - (point.y - projectedBounds.minY) * mapScale,
  });

  const commands: string[] = [];
  const addText = (
    text: string,
    x: number,
    y: number,
    size: number,
    color: string,
    font = "F1",
  ) => {
    commands.push(
      `BT /${font} ${size.toFixed(2)} Tf ${pdfColor(color)} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${pdfSafeText(text)}) Tj ET`,
    );
  };
  const rect = (
    x: number,
    y: number,
    width: number,
    height: number,
    fill: string,
    stroke?: string,
  ) => {
    commands.push(
      `${pdfColor(fill)} rg ${stroke ? `${pdfColor(stroke)} RG 0.6 w` : ""} ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re ${stroke ? "B" : "f"}`,
    );
  };

  rect(mapFrame.x, mapFrame.y, mapFrame.width, mapFrame.height, "#f8fafc", "#94a3b8");
  commands.push(
    `q ${mapFrame.x} ${mapFrame.y} ${mapFrame.width} ${mapFrame.height} re W n`,
  );
  const drawOrder = [
    ...projectedFeatures.filter(
      ({ feature }) => String(feature.properties?.district_id ?? "") !== region?.code,
    ),
    ...projectedFeatures.filter(
      ({ feature }) =>
        region?.level === "district" &&
        String(feature.properties?.district_id ?? "") === region.code,
    ),
  ];
  for (const { feature, polygons } of drawOrder) {
    const properties = feature.properties ?? {};
    const isSelected =
      region?.level === "district" &&
      String(properties.district_id ?? "") === region.code;
    const strokeColor = isSelected ? "#e65100" : "#64748b";
    commands.push(
      `${pdfColor(String(properties.metric_color ?? "#e2e8f0"))} rg ${pdfColor(strokeColor)} RG ${(isSelected ? 1.8 : 0.55).toFixed(2)} w 1 J 1 j`,
    );

    for (const polygon of polygons) {
      let hasPath = false;
      for (const ring of polygon) {
        if (ring.length < 4) continue;
        const firstPoint = projectPosition(ring[0]);
        commands.push(`${firstPoint.x.toFixed(2)} ${firstPoint.y.toFixed(2)} m`);
        for (let index = 1; index < ring.length; index += 1) {
          const point = projectPosition(ring[index]);
          commands.push(`${point.x.toFixed(2)} ${point.y.toFixed(2)} l`);
        }
        commands.push("h");
        hasPath = true;
      }
      if (hasPath) commands.push("B*");
    }
  }
  commands.push("Q");

  rect(0, pageHeight - 106, pageWidth, 106, "#f8fafc");
  rect(0, pageHeight - 106, pageWidth, 3, "#137d75");
  addText("PAKISTAN CLIMATE WATCH", margin, pageHeight - 31, 8, "#137d75", "F2");
  addText("SPATIAL MAP REPORT", pageWidth - margin - 100, pageHeight - 31, 7, "#64748b", "F2");
  addText(details.title, margin, pageHeight - 57, 17, "#0f172a", "F2");
  addText(details.subtitle, margin, pageHeight - 75, 8.5, "#475569");
  addText(`Source: ${details.source}`, margin, pageHeight - 93, 7, "#64748b");

  const legendX = margin;
  const legendY = 43;
  const legendWidth = pageWidth - margin * 2;
  const legendHeight = 104;
  rect(legendX, legendY, legendWidth, legendHeight, "#ffffff", "#cbd5e1");
  addText(details.legendTitle, legendX + 12, legendY + legendHeight - 18, 9, "#0f172a", "F2");
  if (details.legend.type === "classes") {
    const legendItems = [
      ...details.legend.items,
      ...(details.legend.items.some((item) => item.label.toLowerCase().includes("no data"))
        ? []
        : [{ color: "#334155", label: "No data" }]),
    ];
    const columns = Math.min(3, legendItems.length);
    const cellWidth = (legendWidth - 24) / columns;
    legendItems.forEach((item, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const x = legendX + 12 + column * cellWidth;
      const y = legendY + legendHeight - 37 - row * 18;
      rect(x, y - 1, 9, 9, item.color, "#94a3b8");
      addText(item.label, x + 13, y, 6.6, "#334155");
    });
  } else {
    const barX = legendX + 14;
    const barY = legendY + 45;
    const barWidth = legendWidth - 28;
    const steps = 48;
    for (let index = 0; index < steps; index += 1) {
      const ratio = index / (steps - 1);
      const colorIndex = ratio < 0.5 ? 0 : 1;
      const localRatio = ratio < 0.5 ? ratio * 2 : (ratio - 0.5) * 2;
      const left = pdfColor(details.legend.colors[colorIndex])
        .split(" ")
        .map(Number);
      const right = pdfColor(details.legend.colors[colorIndex + 1])
        .split(" ")
        .map(Number);
      const color = `#${left
        .map((component, componentIndex) =>
          Math.round((component + (right[componentIndex] - component) * localRatio) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`;
      rect(barX + (barWidth * index) / steps, barY, barWidth / steps + 0.2, 10, color);
    }
    addText(details.legend.min.toFixed(1), barX, barY - 13, 7, "#334155");
    addText(
      ((details.legend.min + details.legend.max) / 2).toFixed(1),
      barX + barWidth / 2 - 8,
      barY - 13,
      7,
      "#334155",
    );
    addText(details.legend.max.toFixed(1), barX + barWidth - 20, barY - 13, 7, "#334155");
    rect(barX, legendY + 12, 9, 9, "#334155", "#94a3b8");
    addText("No data", barX + 13, legendY + 13, 7, "#334155");
  }

  const center = details.map.getCenter();
  const centerPoint = details.map.project(center);
  const longitudeOffset = 0.1;
  const northPoint = details.map.project([center.lng, center.lat + longitudeOffset]);
  const offsetPoint = details.map.project([center.lng + longitudeOffset, center.lat]);
  const latitudeRadians = (center.lat * Math.PI) / 180;
  const offsetRadians = (longitudeOffset * Math.PI) / 180;
  const surfaceDistanceMeters =
    2 *
    6371008.8 *
    Math.asin(Math.abs(Math.cos(latitudeRadians) * Math.sin(offsetRadians / 2)));
  const projectedDistance = Math.hypot(
    offsetPoint.x - centerPoint.x,
    offsetPoint.y - centerPoint.y,
  );
  const metersPerMapPixel = surfaceDistanceMeters / projectedDistance;

  const northVector = {
    x: northPoint.x - centerPoint.x,
    y: centerPoint.y - northPoint.y,
  };
  const northVectorLength = Math.hypot(northVector.x, northVector.y);
  if (!Number.isFinite(northVectorLength) || northVectorLength === 0) {
    throw new Error("Unable to determine map north direction for PDF export.");
  }
  const northDirection = {
    x: northVector.x / northVectorLength,
    y: northVector.y / northVectorLength,
  };
  const compassBox = {
    x: mapFrame.x + mapFrame.width - 62,
    y: mapFrame.y + mapFrame.height - 62,
    width: 52,
    height: 52,
  };
  rect(compassBox.x, compassBox.y, compassBox.width, compassBox.height, "#ffffff", "#cbd5e1");
  const arrowCenter = { x: compassBox.x + 26, y: compassBox.y + 24 };
  const arrowTip = {
    x: arrowCenter.x + northDirection.x * 17,
    y: arrowCenter.y + northDirection.y * 17,
  };
  const arrowBase = {
    x: arrowTip.x - northDirection.x * 7,
    y: arrowTip.y - northDirection.y * 7,
  };
  const shaftEnd = {
    x: arrowCenter.x - northDirection.x * 7,
    y: arrowCenter.y - northDirection.y * 7,
  };
  const perpendicular = { x: -northDirection.y, y: northDirection.x };
  const arrowPoints = [
    arrowTip,
    { x: arrowBase.x + perpendicular.x * 4.5, y: arrowBase.y + perpendicular.y * 4.5 },
    { x: arrowBase.x + perpendicular.x * 1.5, y: arrowBase.y + perpendicular.y * 1.5 },
    { x: shaftEnd.x + perpendicular.x * 1.5, y: shaftEnd.y + perpendicular.y * 1.5 },
    { x: shaftEnd.x - perpendicular.x * 1.5, y: shaftEnd.y - perpendicular.y * 1.5 },
    { x: arrowBase.x - perpendicular.x * 1.5, y: arrowBase.y - perpendicular.y * 1.5 },
    { x: arrowBase.x - perpendicular.x * 4.5, y: arrowBase.y - perpendicular.y * 4.5 },
  ];
  commands.push(
    `${pdfColor("#137d75")} rg ${arrowPoints
      .map(
        (point, index) =>
          `${point.x.toFixed(2)} ${point.y.toFixed(2)} ${index === 0 ? "m" : "l"}`,
      )
      .join(" ")} h f`,
  );
  addText(
    "N",
    arrowTip.x + northDirection.x * 4 - 3,
    arrowTip.y + northDirection.y * 4 - 3,
    8,
    "#0f172a",
    "F2",
  );

  const targetScaleWidth = 82;
  const maxScaleDistanceKm =
    (targetScaleWidth * metersPerMapPixel) / (mapScale * 1000);
  if (Number.isFinite(maxScaleDistanceKm) && maxScaleDistanceKm > 0) {
    const magnitude = 10 ** Math.floor(Math.log10(maxScaleDistanceKm));
    const scaleDistanceKm =
      [5, 2, 1].map((factor) => factor * magnitude).find((distance) => distance <= maxScaleDistanceKm) ??
      magnitude / 10;
    const scaleWidth = (scaleDistanceKm * 1000 * mapScale) / metersPerMapPixel;
    const scaleX = mapFrame.x + 16;
    const scaleY = mapFrame.y + 24;
    rect(scaleX - 8, scaleY - 19, scaleWidth + 40, 42, "#ffffff", "#cbd5e1");
    rect(scaleX, scaleY, scaleWidth / 2, 4, "#0f172a", "#0f172a");
    rect(scaleX + scaleWidth / 2, scaleY, scaleWidth / 2, 4, "#ffffff", "#0f172a");
    rect(scaleX, scaleY - 2, 1, 8, "#0f172a");
    rect(scaleX + scaleWidth - 1, scaleY - 2, 1, 8, "#0f172a");
    addText("0", scaleX, scaleY - 11, 6.5, "#334155");
    addText(`${scaleDistanceKm} km`, scaleX + scaleWidth - 22, scaleY - 11, 6.5, "#334155");
    addText("Approx. scale at map center", scaleX, scaleY + 10, 6, "#64748b");
  }

  rect(margin, 37, pageWidth - margin * 2, 0.7, "#cbd5e1");
  addText(
    "District colors show the selected measure; dark slate indicates no data. Boundaries are for analytical reference, not legal use.",
    margin,
    26,
    6.4,
    "#475569",
  );
  addText(
    `Prepared by Pakistan Climate Watch | Generated ${details.generatedAt}`,
    margin,
    15,
    6.4,
    "#64748b",
  );
  addText("01 / 01", pageWidth - margin - 30, 15, 6.4, "#64748b");

  const content = new TextEncoder().encode(`${commands.join("\n")}\n`);
  const encoder = new TextEncoder();
  const encode = (value: string) => encoder.encode(value);
  const objects = [
    encode("<< /Type /Catalog /Pages 2 0 R >>"),
    encode("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    encode(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>`,
    ),
    concatenateBytes(
      encode(`<< /Length ${content.length} >>\nstream\n`),
      content,
      encode("endstream"),
    ),
    encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
    encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"),
  ];
  const parts: Uint8Array[] = [encode("%PDF-1.4\n")];
  const offsets = [0];
  let byteLength = parts[0].length;
  objects.forEach((object, index) => {
    offsets.push(byteLength);
    const wrapped = concatenateBytes(
      encode(`${index + 1} 0 obj\n`),
      object,
      encode("\nendobj\n"),
    );
    parts.push(wrapped);
    byteLength += wrapped.length;
  });
  const crossReferenceOffset = byteLength;
  parts.push(
    encode(
      [
        "xref",
        `0 ${objects.length + 1}`,
        "0000000000 65535 f ",
        ...offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n `),
      ].join("\n") +
        `\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${crossReferenceOffset}\n%%EOF`,
    ),
  );
  const pdfBytes = concatenateBytes(...parts);
  const pdfBuffer = new ArrayBuffer(pdfBytes.length);
  new Uint8Array(pdfBuffer).set(pdfBytes);
  return new Blob([pdfBuffer], { type: "application/pdf" });
};

const CommandSelect = ({
  value,
  options,
  placeholder,
  disabled,
  onChange,
  ariaLabel,
  buttonClassName,
  menuAlign = "left",
}: {
  value: string;
  options: SelectOption[];
  placeholder: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  ariaLabel?: string;
  buttonClassName?: string;
  menuAlign?: "left" | "right";
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (!rootRef.current) return;
      if (!rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="spatial-select">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={["spatial-select__trigger inline-flex items-center gap-2 text-left", buttonClassName ?? ""].join(" ")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-300" />
      </button>

      {open ? (
        <div
          role="listbox"
          className={["spatial-select__menu", menuAlign === "right" ? "spatial-select__menu--right" : ""].join(" ")}
        >
          <div className="spatial-select__list">
            {options.length === 0 ? (
              <div className="px-3 py-2 text-xs font-medium text-slate-500">
                {disabled ? "Disabled" : "No options"}
              </div>
            ) : (
              options.map((opt) => {
                const active = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={["spatial-select__option", active ? "is-active" : ""].join(" ")}
                  >
                    <span className="truncate">{opt.label}</span>
                    {active ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};

export const SpatialPage = () => {
  const explore = useExploreState();
  const [variableId, setVariableId] = useState(VARIABLE_FALLBACK);
  const [targetDate, setTargetDate] = useState("");
  const [dateMode, setDateMode] = useState<"auto" | "manual">("auto");
  const [provinceFilter, setProvinceFilter] = useState<string>("");
  const [districtFilter, setDistrictFilter] = useState<string>("");
  const [modalOpen, setModalOpen] = useState(false);
  const [modalVariableId, setModalVariableId] = useState(VARIABLE_FALLBACK);
  const [rangePreset, setRangePreset] = useState<RangePreset>("1y");
  const [series, setSeries] = useState<TimeSeriesPoint[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesError, setSeriesError] = useState<string>();
  const [showDensityLayer, setShowDensityLayer] = useState(false);
  const [narrowScreen, setNarrowScreen] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches,
  );
  const vectorDataRef = useRef<SpatialVectorExportData>();
  const mapRef = useRef<MapLibreMap | null>(null);

  const { selectedRegion, setSelectedRegion, setActiveProvince } = useDashboardStore((state) => ({
    selectedRegion: state.selectedRegion,
    setSelectedRegion: state.setSelectedRegion,
    setActiveProvince: state.setActiveProvince,
  }));

  useEffect(() => {
    setSelectedRegion(undefined);
    setActiveProvince(undefined, undefined);
    setProvinceFilter("");
    setDistrictFilter("");
  }, [setSelectedRegion, setActiveProvince]);

  const downloadMap = () => {
    if (!mapRef.current || !vectorDataRef.current?.featureCollection.features.length) {
      alert("Map boundaries are still loading. Please wait and try again.");
      return;
    }

    try {
      const exportData = vectorDataRef.current;
      const activeRegion = exportData.selectedRegion ?? selectedRegion;
      const selectedFeature =
        activeRegion?.level === "district"
          ? exportData.featureCollection.features.find(
              (feature) => String(feature.properties?.district_id ?? "") === activeRegion.code,
            )
          : undefined;
      const provinceLabel = selectedFeature?.properties?.province_name
        ? String(selectedFeature.properties.province_name)
        : undefined;
      const regionLabel =
        activeRegion?.level === "district" && provinceLabel
          ? provinceLabel
          : activeRegion?.name || "Pakistan";
      const safeName = regionLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const filename = `climate-${safeName}-${variableId}-${normalizedDate || "latest"}.pdf`;

      const values = (snapshotLayer.data?.snapshots ?? [])
        .map((snapshot) =>
          snapshot.value === undefined || snapshot.value === null
            ? Number.NaN
            : Number(snapshot.value),
        )
        .filter(Number.isFinite);
      const min = values.length ? Math.min(...values) : undefined;
      const max = values.length ? Math.max(...values) : undefined;
      const legend = getSpatialLegend(variableId, min, max, showDensityLayer);
      const variableName = showDensityLayer
        ? "Population density"
        : variableMeta?.name ?? variableId.toUpperCase();
      const title = `${variableName} of ${regionLabel}`;
      const mapDate =
        normalizedDate ??
        snapshotLayer.data?.resolved_date ??
        snapshotLayer.data?.latest_date;
      const parsedMapDate = mapDate ? new Date(mapDate) : undefined;
      const formattedDate =
        parsedMapDate && !Number.isNaN(parsedMapDate.getTime())
          ? parsedMapDate.toLocaleDateString(undefined, {
            year: "numeric",
            month: "long",
            day: "numeric",
          })
          : "Latest available";
      const unit = showDensityLayer ? "people/km²" : variableMeta?.unit;
      const subtitle = [
        `Data date: ${formattedDate}`,
        unit ? `Unit: ${unit}` : undefined,
        activeRegion?.level === "district" ? `Highlighted district: ${activeRegion.name}` : undefined,
      ]
        .filter(Boolean)
        .join(" | ");
      const source = showDensityLayer
        ? "Pakistan Census 2023 (PBS)"
        : variableMeta?.source === "Derived"
          ? "Pakistan Climate Watch (derived climate index)"
          : variableMeta?.source ?? "Pakistan Climate Watch dataset";

      const pdf = createVectorMapPdf({
        data: exportData,
        map: mapRef.current,
        title,
        subtitle,
        source,
        generatedAt: format(new Date(), "dd MMM yyyy"),
        legendTitle: showDensityLayer
          ? "Population density (people/km2)"
          : `${variableName}${unit ? ` (${unit})` : ""}`,
        legend,
      });

      const downloadUrl = URL.createObjectURL(pdf);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    } catch (error) {
      console.error("Failed to download map:", error);
      alert("Failed to download map. Please try again.");
    }
  };

  const variableOptions = explore.options?.variables ?? [];
  const indexOptions = explore.options?.indices ?? [];

  const spatialOptions: SpatialOption[] = useMemo(() => {
    const vars = variableOptions.map((item) => ({
      id: item.id,
      name: item.name,
      unit: item.unit,
      source: item.source,
      kind: "variable" as const,
    }));
    const indices = indexOptions.map((item: ClimateIndexOption) => ({
      id: item.id,
      name: item.name,
      unit: item.unit ?? "index",
      source: "Derived",
      kind: "index" as const,
    }));

    const unique = new Map<string, SpatialOption>();
    [...indices, ...vars].forEach((option) => {
      unique.set(option.id, option);
    });

    return Array.from(unique.values());
  }, [variableOptions, indexOptions]);

  const variableMeta: SpatialOption | undefined = spatialOptions.find(
    (item) => item.id === variableId,
  );
  const modalVariableMeta: SpatialOption | undefined = spatialOptions.find(
    (item) => item.id === modalVariableId,
  );

  const normalizedDate = toIsoDate(targetDate);
  const requestedDate = dateMode === "manual" ? normalizedDate : undefined;
  const snapshotLayer = useSnapshotLayer(variableId, requestedDate);

  useEffect(() => {
    if (!spatialOptions.length) return;
    const exists = spatialOptions.some((item) => item.id === variableId);
    if (!exists) {
      setVariableId(spatialOptions[0].id);
    }
  }, [spatialOptions, variableId]);

  useEffect(() => {
    if (!spatialOptions.length) return;
    const exists = spatialOptions.some((item) => item.id === modalVariableId);
    if (!exists) {
      setModalVariableId(spatialOptions[0].id);
    }
  }, [spatialOptions, modalVariableId]);

  const handleProvinceChange = (value: string) => {
    setProvinceFilter(value);
    setDistrictFilter("");
    if (!value) {
      setActiveProvince(undefined, undefined);
      setSelectedRegion(undefined);
      return;
    }
    const province = explore.options?.provinces.find((item) => item.province_id === value);
    setActiveProvince(value, province?.province_name);
    setSelectedRegion({
      level: "province",
      code: value,
      name: province?.province_name ?? value,
    });
  };

  const handleDistrictChange = (value: string) => {
    setDistrictFilter(value);
    if (!value) {
      if (provinceFilter) {
        const province = explore.options?.provinces.find(
          (item) => item.province_id === provinceFilter,
        );
        setSelectedRegion({
          level: "province",
          code: provinceFilter,
          name: province?.province_name ?? provinceFilter,
        });
      } else {
        setSelectedRegion(undefined);
      }
      return;
    }

    const district = explore.options?.districts.find(
      (item) => String(item.district_id) === value,
    );
    if (district) {
      setActiveProvince(String(district.province_id), undefined);
      setSelectedRegion({
        level: "district",
        code: String(district.district_id),
        name: district.district_name,
        data_id: district.data_id ? String(district.data_id) : undefined,
      });
    }
  };

  const provinceOptions = explore.options?.provinces ?? [];
  const districtOptions = (explore.options?.districts ?? []).filter((district) =>
    provinceFilter ? String(district.province_id) === provinceFilter : true,
  );
  const provinceSelectOptions: SelectOption[] = useMemo(() => {
    return provinceOptions.map((p) => ({
      value: String(p.province_id),
      label: p.province_name,
    }));
  }, [provinceOptions]);
  const districtSelectOptions: SelectOption[] = useMemo(() => {
    return districtOptions.map((d) => ({
      value: String(d.district_id),
      label: d.district_name,
    }));
  }, [districtOptions]);

  const latestAvailableDate =
    snapshotLayer.data?.resolved_date || snapshotLayer.data?.latest_date;

  useEffect(() => {
    if (dateMode !== "auto") return;
    if (latestAvailableDate) {
      setTargetDate(latestAvailableDate);
    }
  }, [latestAvailableDate, dateMode]);

  // Sync dropdown filters when a district/province is selected via map click
  useEffect(() => {
    if (!selectedRegion) return;
    if (selectedRegion.level === "district") {
      setModalVariableId(variableId);
      const district = explore.options?.districts.find(
        (d) => String(d.district_id) === selectedRegion.code,
      );
      if (district) {
        setProvinceFilter(String(district.province_id));
        setDistrictFilter(String(district.district_id));
      }
    } else if (selectedRegion.level === "province") {
      if (provinceFilter !== selectedRegion.code) {
        setProvinceFilter(selectedRegion.code);
        setDistrictFilter("");
      }
    }
  }, [selectedRegion, variableId]);

  const resolveRange = (preset: RangePreset) => {
    if (preset === "all") {
      return { start: undefined, end: undefined };
    }
    const end = latestAvailableDate ? new Date(latestAvailableDate) : new Date();
    if (Number.isNaN(end.getTime())) {
      return { start: undefined, end: undefined };
    }
    const months = preset === "6m" ? 6 : preset === "1y" ? 12 : 24;
    const start = subMonths(end, months);
    return {
      start: start.toISOString().split("T")[0],
      end: end.toISOString().split("T")[0],
    };
  };

  useEffect(() => {
    if (!modalOpen || selectedRegion?.level !== "district") return;
    let active = true;
    const range = resolveRange(rangePreset);
    setSeriesLoading(true);
    setSeriesError(undefined);
    fetchTimeSeries({
      district_id: selectedRegion.code,
      data_id: selectedRegion.data_id ?? undefined,
      variable_id: modalVariableId,
      start_date: range.start,
      end_date: range.end,
    })
      .then((points) => {
        if (!active) return;
        setSeries(points);
      })
      .catch((err) => {
        console.error(err);
        if (active) setSeriesError("Failed to load time series.");
      })
      .finally(() => {
        if (active) setSeriesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [modalOpen, selectedRegion, modalVariableId, rangePreset, latestAvailableDate]);

  const sortedSeries = useMemo(() => {
    if (!series.length) return [];
    return [...series].sort((a, b) => a.date.localeCompare(b.date));
  }, [series]);

  const currentPoint = sortedSeries[sortedSeries.length - 1];
  const averageValue = useMemo(() => {
    if (!sortedSeries.length) return undefined;
    const sum = sortedSeries.reduce((acc, p) => acc + p.value, 0);
    return sum / sortedSeries.length;
  }, [sortedSeries]);

  /**
   * Generate context-aware trend label based on variable type.
   * - For drought indices (SPI/SPEI): higher is better (recovering from drought)
   * - For vegetation (NDVI/VCI): higher is better (healthier vegetation)
   * - For temperature: direction shown without value judgment (depends on season)
   */
  const trendLabel = useMemo(() => {
    if (sortedSeries.length < 2) return "—";
    const first = sortedSeries[0].value;
    const last = sortedSeries[sortedSeries.length - 1].value;
    const diff = last - first;
    
    if (Math.abs(diff) < 0.01) return "→ Steady";
    
    const varId = modalVariableId.toLowerCase();
    const isIncreasing = diff > 0;
    const arrow = isIncreasing ? "↑" : "↓";
    
    // Drought indices: higher is better (recovering from drought)
    if (varId.startsWith("spi") || varId.startsWith("spei")) {
      return isIncreasing ? "↑ Improving" : "↓ Worsening";
    }
    
    // Vegetation: higher is better
    if (varId.includes("ndvi") || varId.includes("vci")) {
      return isIncreasing ? "↑ Improving" : "↓ Declining";
    }
    
    // Temperature: show direction without judgment (context-dependent)
    if (varId.includes("temp")) {
      return `${arrow} ${isIncreasing ? "Warming" : "Cooling"}`;
    }
    
    // Default: just show direction
    return `${arrow} ${isIncreasing ? "Increasing" : "Decreasing"}`;
  }, [sortedSeries, modalVariableId]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const onChange = () => setNarrowScreen(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [modalOpen]);

  const quickSwitch = (id: string) => {
    setModalVariableId(id);
  };

  const rangeButtons: { id: RangePreset; label: string }[] = [
    { id: "6m", label: "6 months" },
    { id: "1y", label: "1 year" },
    { id: "2y", label: "2 years" },
    { id: "all", label: "All time" },
  ];

  const controlsBar = (
    <section className="spatial-controls-bar" aria-label="Map layers and location">
      <header className="spatial-controls-bar__stack">
        <p className="spatial-controls-bar__title">Layers and location</p>
        <div className="spatial-controls">
          <div className="spatial-control-group">
            <span className="spatial-control-label">Choose a location</span>
          <div className="flex items-center gap-2 rounded-2xl border border-gray-300/70 bg-white/80 px-2 py-1 shadow-sm dark:border-slate-700/70 dark:bg-slate-950/35">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              <MapPin className="h-4 w-4" />
            </span>

            <div className="flex items-end">
              <div className="spatial-location-field">
                <span className="spatial-location-label">Province</span>
              <CommandSelect
                value={provinceFilter}
                options={provinceSelectOptions}
                placeholder={explore.loading ? "Loading provinces…" : "Select province…"}
                disabled={!provinceSelectOptions.length}
                onChange={(val) => handleProvinceChange(val)}
                ariaLabel="Choose a province"
              />
              </div>

              <div className="mx-2 h-6 w-px bg-gray-200/70 dark:bg-slate-800/70" />

              <div className="spatial-location-field">
                <span className="spatial-location-label">District</span>
              <CommandSelect
                value={districtFilter}
                options={districtSelectOptions}
                placeholder={
                  !provinceFilter
                    ? "Select district…"
                    : explore.loading
                      ? "Loading districts…"
                      : "Select district…"
                }
                disabled={!provinceFilter || !districtSelectOptions.length}
                onChange={(val) => handleDistrictChange(val)}
                ariaLabel="Choose a district"
              />
              </div>
            </div>

            {provinceFilter || districtFilter ? (
              <button
                type="button"
                onClick={() => {
                  setProvinceFilter("");
                  setDistrictFilter("");
                  setSelectedRegion(undefined);
                  setActiveProvince(undefined, undefined);
                }}
                className="ml-1 inline-flex h-7 w-7 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-300 dark:hover:bg-slate-800/60 dark:hover:text-white"
                title="Clear location"
                aria-label="Clear location"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>
          </div>

          <div className="spatial-control-group spatial-control-group--measure">
            <span className="spatial-control-label">Climate measure</span>
            <CommandSelect
              value={variableId}
              options={spatialOptions.map((variable) => ({
                value: variable.id,
                label: variable.name,
              }))}
              placeholder="Select a measure…"
              disabled={!spatialOptions.length}
              onChange={setVariableId}
              ariaLabel="Climate measure"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 md:justify-end">
          <button
            type="button"
            onClick={downloadMap}
            title="Download the current map as a PDF"
            className="spatial-download-button"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export map PDF</span>
          </button>
          <button
            type="button"
            onClick={() => setShowDensityLayer((v) => !v)}
            aria-pressed={showDensityLayer}
            title={showDensityLayer ? "Hide population overlay" : "Show population overlay"}
            className={[
              "spatial-density-button",
              showDensityLayer
                ? "spatial-density-button--active"
                : "",
            ].join(" ")}
          >
            <Users className="h-3.5 w-3.5" />
            <span>Population</span>
          </button>
          <label className="spatial-date-control" htmlFor="spatial-date">
            <span className="spatial-control-label">Data date</span>
            <input
              id="spatial-date"
              aria-label="Choose climate data date"
              type="date"
              value={targetDate}
              onChange={(event) => {
                const value = event.target.value;
                setTargetDate(value);
                setDateMode(value ? "manual" : "auto");
              }}
              className="spatial-date-input"
            />
            {!targetDate && <span className="spatial-date-latest">Latest</span>}
          </label>
        </div>
      </header>
    </section>
  );

  const workspace = (
    <section className="spatial-stage">
      <div className="spatial-help page-globe-card">
        <div>
          <p className="spatial-help__eyebrow">Climate map explorer</p>
          <h2 className="spatial-help__title">Explore climate conditions by location</h2>
          <p className="spatial-help__copy">
            1. Choose a province, then a district. 2. Pick a climate measure and date. The map and colors update to show conditions for that area.
          </p>
        </div>
        <div className="spatial-help__status">
          <span className="spatial-help__status-label">Area shown</span>
          <span className="spatial-help__hint">
            <MapPin size={15} /> {selectedRegion?.name ?? "All Pakistan"}
          </span>
        </div>
      </div>
      <div className="spatial-workspace">
      {controlsBar}
      <div className="spatial-map-shell">
        <SpatialModule
          variableId={variableId}
          variableName={variableMeta?.name ?? "Variable"}
          variableUnit={variableMeta?.unit}
          targetDate={normalizedDate}
          fullBleed
          showHeader={false}
          onOpenModal={() => setModalOpen(true)}
          snapshots={snapshotLayer.data}
          snapshotsLoading={snapshotLayer.loading}
          snapshotsError={snapshotLayer.error}
          showDensityLayer={showDensityLayer}
          onMapReady={(map) => {
            mapRef.current = map;
          }}
          onVectorDataReady={(data) => {
            vectorDataRef.current = data;
          }}
        />
        {/* Inspector removed for cleaner full-screen map; modal handles details */}
        {modalOpen && selectedRegion?.level === "district" && (
          <div className="spatial-modal__backdrop" onClick={() => setModalOpen(false)}>
            <div
              className="spatial-modal"
              onClick={(event) => event.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <header className="spatial-modal__header">
                <div>
                  <h3>{selectedRegion.name}</h3>
                  <p>{(() => {
                    const district = explore.options?.districts.find(
                      (d) => String(d.district_id) === selectedRegion.code,
                    );
                    const province = district
                      ? explore.options?.provinces.find(
                          (p) => String(p.province_id) === String(district.province_id),
                        )
                      : undefined;
                    return province?.province_name ?? "District";
                  })()}</p>
                </div>
                <button type="button" onClick={() => setModalOpen(false)}>
                  ×
                </button>
              </header>

              <div className="spatial-modal__controls">
                <label>
                  Variable
                  <select
                    value={modalVariableId}
                    onChange={(event) => setModalVariableId(event.target.value)}
                  >
                    {spatialOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="spatial-modal__range">
                  {rangeButtons.map((btn) => (
                    <button
                      key={btn.id}
                      type="button"
                      className={btn.id === rangePreset ? "is-active" : ""}
                      onClick={() => setRangePreset(btn.id)}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="spatial-modal__chart">
                {seriesLoading ? (
                  <p>Loading time series…</p>
                ) : seriesError ? (
                  <p>{seriesError}</p>
                ) : sortedSeries.length === 0 ? (
                  <p>No data available.</p>
                ) : (
                  <ResponsiveContainer width="100%" height={narrowScreen ? 148 : 220}>
                    <LineChart data={sortedSeries} margin={{ top: 4, right: 4, left: 0, bottom: narrowScreen ? 24 : 52 }}>
                      <XAxis dataKey="date" tick={<ChartXAxisTick mode="monthYear" />} interval="preserveStartEnd" tickMargin={4} />
                      <YAxis />
                      <Tooltip
                        labelFormatter={(label) => format(new Date(label as string), "MMM d, yyyy")}
                        formatter={(value: any) => [
                          `${Number(value).toFixed(2)}${modalVariableMeta?.unit ? ` ${modalVariableMeta.unit}` : ""}`,
                          modalVariableMeta?.name ?? "Value",
                        ]}
                      />
                      <Line type="monotone" dataKey="value" stroke="#6366f1" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>

              <div className="spatial-modal__stats">
                <div>
                  <p>Current</p>
                  <strong>
                    {currentPoint
                      ? `${currentPoint.value.toFixed(2)}${modalVariableMeta?.unit ? ` ${modalVariableMeta.unit}` : ""}`
                      : "—"}
                  </strong>
                </div>
                <div>
                  <p>Average</p>
                  <strong>
                    {averageValue !== undefined
                      ? `${averageValue.toFixed(2)}${modalVariableMeta?.unit ? ` ${modalVariableMeta.unit}` : ""}`
                      : "—"}
                  </strong>
                </div>
                <div>
                  <p>Trend</p>
                  <strong>{trendLabel}</strong>
                </div>
              </div>

              <div className="spatial-modal__quick">
                <span>Quick switch:</span>
                {[
                  { id: "temp_mean", label: "Temperature" },
                  { id: "precipitation", label: "Rainfall" },
                  { id: "vci", label: "VCI" },
                ]
                  .filter((item) => spatialOptions.some((opt) => opt.id === item.id))
                  .map((item) => (
                    <button key={item.id} type="button" onClick={() => quickSwitch(item.id)}>
                      {item.label}
                    </button>
                  ))}
              </div>
            </div>
          </div>
        )}
      </div>
      </div>
    </section>
  );

  return <DashboardShell pageTitle="Spatial" workspace={workspace} />;
};

export default SpatialPage;
