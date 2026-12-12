import { useEffect, useMemo, useRef, useState } from "react";
import { format, subYears } from "date-fns";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ChartXAxisTick } from "../../components/charts/ChartXAxisTick";
import { DashboardShell } from "../../layout/DashboardShell";
import { useExploreState } from "../../hooks/useExploreState";
import { fetchTimeSeries } from "../../services/exploreApi";
import { useSnapshotLayer } from "../../hooks/useSnapshotLayer";
import type {
  ClimateIndexOption,
  DistrictOption,
  TimeSeriesPoint,
  VariableOption,
} from "../../types/timeseries";
import { BarChart3, Check, ChevronDown } from "lucide-react";
import "./AnalyticsPage.css";

type TabId =
  | "timeseries"
  | "compare"
  | "temporal"
  | "rankings"
  | "correlation"
  | "seasonal"
  | "export";

const ANALYSIS_SECTIONS: {
  id: TabId;
  label: string;
  description: string;
}[] = [
  { id: "timeseries", label: "Time-series", description: "Track one climate measure over time." },
  { id: "compare", label: "Compare", description: "Compare patterns across districts." },
  { id: "temporal", label: "Temporal", description: "Compare two time periods." },
  { id: "rankings", label: "Rankings", description: "Find districts with the highest or lowest values." },
  { id: "correlation", label: "Correlation", description: "Explore how two climate measures relate." },
  { id: "seasonal", label: "Seasonal", description: "See how conditions vary through the year." },
  { id: "export", label: "Export", description: "Prepare selected data for download." },
];

type RangePreset = "1y" | "5y" | "10y" | "all";

type AnalyticsVariable = {
  id: string;
  name: string;
  unit?: string;
  kind: "variable" | "index";
};

const RANGE_OPTIONS: { id: RangePreset; label: string; years?: number }[] = [
  { id: "1y", label: "1 yr", years: 1 },
  { id: "5y", label: "5 yr", years: 5 },
  { id: "10y", label: "10 yr", years: 10 },
  { id: "all", label: "All time" },
];

const COLORS = ["#2563eb", "#16a34a", "#f97316", "#a855f7", "#ef4444", "#14b8a6"];

const toIsoDate = (value?: Date) =>
  value ? value.toISOString().split("T")[0] : undefined;

const toNumber = (value: unknown) => {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

const computeStats = (points: TimeSeriesPoint[]) => {
  const values = points.map((p) => p.value).filter((v) => Number.isFinite(v));
  if (!values.length) return null;
  
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const min = Math.min(...values);
  const max = Math.max(...values);
  
  // Use sample variance (n-1) for unbiased estimator of population variance.
  // Climate data are samples from an underlying stochastic process.
  // Requires at least 2 values; for n=1, std is undefined.
  let std = 0;
  if (values.length >= 2) {
    const variance =
      values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / (values.length - 1);
    std = Math.sqrt(variance);
  }
  
  return { mean, min, max, std };
};

/**
 * Determine how stale the data is and return appropriate warning level.
 * Users need to know if "Current" value is actually current or months old.
 */
type StalenessLevel = "fresh" | "info" | "warning" | "critical";
const getDataStaleness = (dateStr: string | undefined): { level: StalenessLevel; label: string | null; daysOld: number | null } => {
  if (!dateStr) return { level: "critical", label: "No date", daysOld: null };
  
  const dataDate = new Date(dateStr);
  if (Number.isNaN(dataDate.getTime())) return { level: "critical", label: "Invalid date", daysOld: null };
  
  const daysOld = Math.floor((Date.now() - dataDate.getTime()) / (1000 * 60 * 60 * 24));
  
  if (daysOld > 90) return { level: "critical", label: "⚠️ 3+ months old", daysOld };
  if (daysOld > 30) return { level: "warning", label: "⚠️ 1+ month old", daysOld };
  if (daysOld > 7) return { level: "info", label: "1+ week ago", daysOld };
  return { level: "fresh", label: null, daysOld };
};

/**
 * Compute linear trend per year from time series data.
 * 
 * Works correctly for ANY data frequency (daily, 16-day, monthly, yearly)
 * by calculating actual time span rather than assuming daily intervals.
 * 
 * @param points - Array of time series data points
 * @returns Slope in units per year, or null if insufficient data
 */
const computeTrendPerYear = (points: TimeSeriesPoint[]) => {
  if (points.length < 2) return null;
  
  const series = [...points].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  );
  
  // Calculate actual time span in years (handles any frequency)
  const firstDate = new Date(series[0].date).getTime();
  const lastDate = new Date(series[series.length - 1].date).getTime();
  const msPerYear = 365.25 * 24 * 60 * 60 * 1000;
  const yearsSpan = (lastDate - firstDate) / msPerYear;
  
  // Need at least ~1 month of data for meaningful trend
  if (yearsSpan < 0.08) return null;
  
  // Express X values in years from start (not day indices)
  // This makes the slope directly interpretable as "change per year"
  const xs = series.map((p) => (new Date(p.date).getTime() - firstDate) / msPerYear);
  const ys = series.map((p) => p.value);
  
  const meanX = xs.reduce((acc, v) => acc + v, 0) / xs.length;
  const meanY = ys.reduce((acc, v) => acc + v, 0) / ys.length;
  
  const numerator = xs.reduce((acc, x, idx) => acc + (x - meanX) * (ys[idx] - meanY), 0);
  const denominator = xs.reduce((acc, x) => acc + Math.pow(x - meanX, 2), 0);
  
  if (!denominator) return null;
  
  // Slope is already per-year because X is in years
  return numerator / denominator;
};

const formatTrend = (trend: number | null) => {
  if (trend === null) return "—";
  const abs = Math.abs(trend);
  const formatted = abs < 0.01 ? trend.toFixed(4) : trend.toFixed(2);
  return formatted;
};

const computePercentile = (values: number[], value: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  
  // Count values strictly less than current value
  const countBelow = sorted.filter((v) => v < value).length;
  
  // If current value is not in the dataset, use simple formula
  // If current value equals some baseline values, use midpoint method
  const countEqual = sorted.filter((v) => v === value).length;
  
  // Percentile = (countBelow + 0.5 * countEqual) / total * 100
  // This handles ties correctly (values equal to current get 50% weight)
  const percentile = ((countBelow + 0.5 * countEqual) / sorted.length) * 100;
  
  // Round to 1 decimal place for precision
  return Math.round(percentile * 10) / 10;
};

const computeQuantile = (values: number[], quantile: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * quantile;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
};

const isWorseChange = (variableId: string, diff: number) => {
  const direction = severityDirection(variableId);
  return direction === "asc" ? diff < 0 : diff > 0;
};

const severityDirection = (variableId: string) => {
  const id = variableId.toLowerCase();
  if (id.startsWith("spi") || id.startsWith("spei")) return "asc";
  if (id.includes("ndvi") || id.includes("vci")) return "asc";
  if (id.includes("precip") || id.includes("rain")) return "asc";
  if (id.includes("temp") || id.includes("heat")) return "desc";
  return "desc";
};

const shouldUseSumAggregation = (variableId: string) => {
  const id = variableId.toLowerCase();
  return id.includes("precip") || id.includes("rain");
};

const rankLabel = (variableId: string) => {
  const direction = severityDirection(variableId);
  return direction === "asc"
    ? "Ranked by severity (most affected districts first)."
    : "Ranked by intensity (highest values first).";
};

type AnalyticsChoice = { value: string; label: string };

const AnalyticsSelect = ({
  value,
  options,
  placeholder = "Select…",
  disabled,
  onChange,
  ariaLabel,
}: {
  value: string;
  options: AnalyticsChoice[];
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  ariaLabel?: string;
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selected = options.find((option) => option.value === value);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="analytics-select">
      <button
        type="button"
        disabled={disabled}
        className="analytics-select__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown className="h-4 w-4 shrink-0" />
      </button>
      {open ? (
        <div className="analytics-select__menu" role="listbox">
          <div className="analytics-select__list">
            {options.length === 0 ? (
              <div className="analytics-select__empty">{disabled ? "Disabled" : "No options"}</div>
            ) : (
              options.map((option) => {
                const active = option.value === value;
                return (
                  <button
                    key={option.value || option.label}
                    type="button"
                    className={active ? "analytics-select__option is-active" : "analytics-select__option"}
                    onClick={() => {
                      onChange(option.value);
                      setOpen(false);
                    }}
                  >
                    <span className="truncate">{option.label}</span>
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

const TabBar = ({
  items,
  value,
  onChange,
}: {
  items: { value: string; label: string; icon?: React.ComponentType<{ className?: string }> }[];
  value: string;
  onChange: (value: any) => void;
}) => (
  <div className="flex items-center gap-1 border-b border-gray-200/70 dark:border-slate-800/70 mb-4">
    {items.map((item) => {
      const active = item.value === value;
      const Icon = item.icon;
      return (
        <button
          key={item.value}
          type="button"
          onClick={() => onChange(item.value)}
          className={[
            "relative -mb-px flex items-center gap-2 px-3 py-2 text-xs font-semibold transition-colors",
            active
              ? "text-primary-600 dark:text-primary-400"
              : "text-gray-500 hover:text-gray-900 dark:text-slate-400 dark:hover:text-white",
          ].join(" ")}
        >
          {Icon && <Icon className="h-3.5 w-3.5" />}
          {item.label}
          {active ? (
            <span className="absolute left-0 right-0 -bottom-px h-0.5 rounded-full bg-primary-600" />
          ) : null}
        </button>
      );
    })}
  </div>
);

export const AnalyticsPage = () => {
  const explore = useExploreState();
  const [activeTab, setActiveTab] = useState<TabId>("timeseries");
  const [rangePreset, setRangePreset] = useState<RangePreset>("1y");
  const [variableId, setVariableId] = useState<string>("");
  const [compareVariableId, setCompareVariableId] = useState<string>("");
  const [rankingVariableId, setRankingVariableId] = useState<string>("");
  const [districtId, setDistrictId] = useState<string>("");
  const [compareDistrictIds, setCompareDistrictIds] = useState<string[]>([]);
  const [compareAddId, setCompareAddId] = useState<string>("");
  const [provinceId, setProvinceId] = useState<string>("");
  const [singleSeries, setSingleSeries] = useState<TimeSeriesPoint[]>([]);
  const [singleLoading, setSingleLoading] = useState(false);
  const [singleError, setSingleError] = useState<string>();
  const [compareSeries, setCompareSeries] = useState<Record<string, TimeSeriesPoint[]>>({});
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareProgress, setCompareProgress] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });
  const [rankingDate, setRankingDate] = useState<string>("");
  const [correlationVarA, setCorrelationVarA] = useState<string>("");
  const [correlationVarB, setCorrelationVarB] = useState<string>("");
  const [correlationSeries, setCorrelationSeries] = useState<{
    a: TimeSeriesPoint[];
    b: TimeSeriesPoint[];
  }>({ a: [], b: [] });
  const [correlationLoading, setCorrelationLoading] = useState(false);
  const [correlationError, setCorrelationError] = useState<string>();
  const [seasonalVariableId, setSeasonalVariableId] = useState<string>("");
  const [seasonalSeries, setSeasonalSeries] = useState<TimeSeriesPoint[]>([]);
  const [seasonalLoading, setSeasonalLoading] = useState(false);
  const [seasonalError, setSeasonalError] = useState<string>();
  const [exportDistrictIds, setExportDistrictIds] = useState<string[]>([]);
  const [exportVariableIds, setExportVariableIds] = useState<string[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportAddDistrictId, setExportAddDistrictId] = useState<string>("");
  const [exportAddVariableId, setExportAddVariableId] = useState<string>("");
  const today = new Date();
  const currentYear = today.getFullYear();
  const [periodAStart, setPeriodAStart] = useState<string>(`${currentYear - 1}-01-01`);
  const [periodAEnd, setPeriodAEnd] = useState<string>(`${currentYear - 1}-12-31`);
  const [periodBStart, setPeriodBStart] = useState<string>(`${currentYear}-01-01`);
  const [periodBEnd, setPeriodBEnd] = useState<string>(`${currentYear}-12-31`);
  const [periodASeries, setPeriodASeries] = useState<TimeSeriesPoint[]>([]);
  const [periodBSeries, setPeriodBSeries] = useState<TimeSeriesPoint[]>([]);
  const [temporalVariableId, setTemporalVariableId] = useState<string>("");
  const [temporalLoading, setTemporalLoading] = useState(false);
  const [temporalError, setTemporalError] = useState<string>();
  const [baselineStartYear, setBaselineStartYear] = useState<number>(1981);
  const [baselineEndYear, setBaselineEndYear] = useState<number>(2010);
  const [anomalyDate, setAnomalyDate] = useState<string>("");
  const [baselineSeries, setBaselineSeries] = useState<TimeSeriesPoint[]>([]);
  const [anomalyCurrentValue, setAnomalyCurrentValue] = useState<number | null>(null);
  const [anomalyLoading, setAnomalyLoading] = useState(false);
  const [anomalyError, setAnomalyError] = useState<string>();
  const [anomalyRun, setAnomalyRun] = useState(0);

  const cacheRef = useRef(new Map<string, TimeSeriesPoint[]>());

  const variables = explore.options?.variables ?? [];
  const indices = explore.options?.indices ?? [];
  const districts = explore.options?.districts ?? [];
  const provinces = explore.options?.provinces ?? [];

  const variableOptions: AnalyticsVariable[] = useMemo(() => {
    const vars = variables.map((item: VariableOption) => ({
      id: item.id,
      name: item.name,
      unit: item.unit,
      kind: "variable" as const,
    }));
    const idx = indices.map((item: ClimateIndexOption) => ({
      id: item.id,
      name: item.name,
      unit: item.unit ?? "index",
      kind: "index" as const,
    }));
    const combined = [...idx, ...vars];
    const seen = new Set<string>();
    return combined.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [variables, indices]);

  const districtMap = useMemo(() => {
    return new Map(districts.map((d: DistrictOption) => [String(d.district_id), d]));
  }, [districts]);

  const filteredDistricts = useMemo(() => {
    if (!provinceId) return districts;
    return districts.filter((district) => String(district.province_id) === provinceId);
  }, [districts, provinceId]);

  useEffect(() => {
    if (!variableOptions.length || !districts.length) return;
    if (!variableId) {
      const preferred = variableOptions.find((item) => item.id === "spi3");
      setVariableId(preferred?.id ?? variableOptions[0].id);
    }
    if (!compareVariableId) {
      setCompareVariableId(variableOptions[0].id);
    }
    if (!rankingVariableId) {
      setRankingVariableId(variableOptions[0].id);
    }
    if (!correlationVarA) {
      setCorrelationVarA(variableOptions[0].id);
    }
    if (!correlationVarB) {
      setCorrelationVarB(variableOptions[0].id);
    }
    if (!seasonalVariableId) {
      setSeasonalVariableId(variableOptions[0].id);
    }
    if (!temporalVariableId) {
      setTemporalVariableId(variableOptions[0].id);
    }
    if (!districtId) {
      setDistrictId(String(districts[0].district_id));
    }
    if (!compareDistrictIds.length) {
      setCompareDistrictIds([String(districts[0].district_id)]);
    }
  }, [
    variableOptions,
    districts,
    variableId,
    districtId,
    compareVariableId,
    rankingVariableId,
    compareDistrictIds.length,
    correlationVarA,
    correlationVarB,
    seasonalVariableId,
    temporalVariableId,
  ]);

  useEffect(() => {
    if (!filteredDistricts.length) return;
    if (districtId && filteredDistricts.some((d) => String(d.district_id) === districtId)) {
      return;
    }
    setDistrictId(String(filteredDistricts[0].district_id));
  }, [filteredDistricts, districtId]);

  useEffect(() => {
    if (!provinceId) return;
    setCompareDistrictIds((prev) =>
      prev.filter((id) =>
        filteredDistricts.some((district) => String(district.district_id) === id),
      ),
    );
  }, [provinceId, filteredDistricts]);

  const { startDate, endDate } = useMemo(() => {
    const end = new Date();
    if (rangePreset === "all") {
      return { startDate: undefined, endDate: toIsoDate(end) };
    }
    const years = RANGE_OPTIONS.find((opt) => opt.id === rangePreset)?.years ?? 1;
    const start = subYears(end, years);
    return { startDate: toIsoDate(start), endDate: toIsoDate(end) };
  }, [rangePreset]);

  const selectedVariable = variableOptions.find((item) => item.id === variableId);
  const selectedCompareVariable = variableOptions.find(
    (item) => item.id === compareVariableId,
  );
  const selectedRankingVariable = variableOptions.find(
    (item) => item.id === rankingVariableId,
  );
  const selectedCorrelationA = variableOptions.find((item) => item.id === correlationVarA);
  const selectedCorrelationB = variableOptions.find((item) => item.id === correlationVarB);
  const selectedSeasonalVariable = variableOptions.find(
    (item) => item.id === seasonalVariableId,
  );
  const selectedTemporalVariable = variableOptions.find(
    (item) => item.id === temporalVariableId,
  );

  useEffect(() => {
    if (!districtId || !variableId) return;
    const district = districtMap.get(districtId);
    setSingleLoading(true);
    setSingleError(undefined);
    fetchTimeSeries({
      district_id: districtId,
      data_id: district?.data_id ?? undefined,
      variable_id: variableId,
      start_date: startDate,
      end_date: endDate,
    })
      .then((data) => setSingleSeries(data))
      .catch((err: any) => {
        console.error(err);
        setSingleError(err?.response?.status === 404 ? "No data available." : "Failed to load time series.");
        setSingleSeries([]);
      })
      .finally(() => setSingleLoading(false));
  }, [districtId, variableId, startDate, endDate, districtMap]);

  useEffect(() => {
    if (!compareDistrictIds.length || !compareVariableId) return;
    let cancelled = false;
    const run = async () => {
      setCompareLoading(true);
      setCompareProgress({ current: 0, total: compareDistrictIds.length });
      const results: Record<string, TimeSeriesPoint[]> = {};
      let current = 0;
      for (const id of compareDistrictIds) {
        current += 1;
        if (cancelled) return;
        setCompareProgress({ current, total: compareDistrictIds.length });
        const district = districtMap.get(id);
        const cacheKey = `${id}:${compareVariableId}:${startDate ?? ""}:${endDate ?? ""}`;
        const cached = cacheRef.current.get(cacheKey);
        if (cached) {
          results[id] = cached;
          continue;
        }
        try {
          const data = await fetchTimeSeries({
            district_id: id,
            data_id: district?.data_id ?? undefined,
            variable_id: compareVariableId,
            start_date: startDate,
            end_date: endDate,
          });
          results[id] = data;
          cacheRef.current.set(cacheKey, data);
        } catch (err) {
          console.error(err);
          results[id] = [];
        }
      }
      if (!cancelled) {
        setCompareSeries(results);
        setCompareLoading(false);
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [compareDistrictIds, compareVariableId, startDate, endDate, districtMap]);

  const sortedSingleSeries = useMemo(() => {
    return [...singleSeries].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
    );
  }, [singleSeries]);

  const singleStats = useMemo(() => computeStats(sortedSingleSeries), [sortedSingleSeries]);
  const singleTrend = useMemo(
    () => computeTrendPerYear(sortedSingleSeries),
    [sortedSingleSeries],
  );

  const compareChartData = useMemo(() => {
    const map = new Map<string, Record<string, number | string>>();
    compareDistrictIds.forEach((id) => {
      const series = compareSeries[id] ?? [];
      series.forEach((point) => {
        const row = map.get(point.date) ?? { date: point.date };
        row[id] = point.value;
        map.set(point.date, row);
      });
    });
    return Array.from(map.values()).sort(
      (a, b) => new Date(a.date as string).getTime() - new Date(b.date as string).getTime(),
    );
  }, [compareSeries, compareDistrictIds]);

  const compareRows = useMemo(() => {
    return compareDistrictIds.map((id) => {
      const series = [...(compareSeries[id] ?? [])].sort(
        (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
      );
      const stats = computeStats(series);
      const trend = computeTrendPerYear(series);
      const latestPoint = series.length ? series[series.length - 1] : undefined;
      const latest = latestPoint?.value;
      const latestDate = latestPoint?.date;
      const staleness = getDataStaleness(latestDate);
      return { id, latest, latestDate, staleness, stats, trend };
    });
  }, [compareSeries, compareDistrictIds]);

  useEffect(() => {
    if (activeTab !== "temporal") return;
    if (!districtId || !temporalVariableId) return;
    let cancelled = false;
    const district = districtMap.get(districtId);
    if (!periodAStart || !periodAEnd || !periodBStart || !periodBEnd) return;
    setTemporalLoading(true);
    setTemporalError(undefined);
    Promise.all([
      fetchTimeSeries({
        district_id: districtId,
        data_id: district?.data_id ?? undefined,
        variable_id: temporalVariableId,
        start_date: periodAStart,
        end_date: periodAEnd,
      }),
      fetchTimeSeries({
        district_id: districtId,
        data_id: district?.data_id ?? undefined,
        variable_id: temporalVariableId,
        start_date: periodBStart,
        end_date: periodBEnd,
      }),
    ])
      .then(([a, b]) => {
        if (cancelled) return;
        setPeriodASeries(a);
        setPeriodBSeries(b);
      })
      .catch((err: any) => {
        console.error(err);
        if (!cancelled) {
          setTemporalError(
            err?.response?.status === 404
              ? "No data for the selected period(s)."
              : "Failed to load temporal comparison data.",
          );
          setPeriodASeries([]);
          setPeriodBSeries([]);
        }
      })
      .finally(() => {
        if (!cancelled) setTemporalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    districtId,
    temporalVariableId,
    periodAStart,
    periodAEnd,
    periodBStart,
    periodBEnd,
    districtMap,
  ]);

  useEffect(() => {
    if (activeTab !== "temporal") return;
    if (!districtId || !temporalVariableId) return;
    let cancelled = false;
    const district = districtMap.get(districtId);
    const start = `${baselineStartYear}-01-01`;
    const end = `${baselineEndYear}-12-31`;
    setAnomalyLoading(true);
    setAnomalyError(undefined);
    Promise.all([
      fetchTimeSeries({
        district_id: districtId,
        data_id: district?.data_id ?? undefined,
        variable_id: temporalVariableId,
        start_date: start,
        end_date: end,
      }),
      anomalyDate
        ? fetchTimeSeries({
            district_id: districtId,
            data_id: district?.data_id ?? undefined,
            variable_id: temporalVariableId,
            start_date: anomalyDate,
            end_date: anomalyDate,
          })
        : Promise.resolve([]),
    ])
      .then(([baselineData, currentData]) => {
        if (cancelled) return;
        setBaselineSeries(baselineData);
        
        // Handle missing data for current date
        if (anomalyDate && (!currentData || currentData.length === 0)) {
          setAnomalyError(
            `No data available for ${anomalyDate}. ERA5-Land has ~5 day processing lag. Try clicking the "Latest" button for a date with available data.`
          );
          setAnomalyCurrentValue(null);
          return;
        }
        
        const current = currentData?.[0]?.value;
        if (typeof current !== "number" || !Number.isFinite(current)) {
          setAnomalyError(
            "Invalid or missing data for the selected date. Please choose a different date."
          );
          setAnomalyCurrentValue(null);
          return;
        }
        
        setAnomalyCurrentValue(current);
      })
      .catch((err: any) => {
        console.error(err);
        if (!cancelled) {
          setAnomalyError(
            err?.response?.status === 404
              ? "No data for the selected baseline/current date. ERA5-Land has ~5 day processing lag."
              : "Failed to load baseline data.",
          );
          setBaselineSeries([]);
          setAnomalyCurrentValue(null);
        }
      })
      .finally(() => {
        if (!cancelled) setAnomalyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    districtId,
    temporalVariableId,
    baselineStartYear,
    baselineEndYear,
    anomalyDate,
    anomalyRun,
    districtMap,
  ]);

  useEffect(() => {
    if (!districtId || !correlationVarA || !correlationVarB) return;
    let cancelled = false;
    const district = districtMap.get(districtId);
    setCorrelationLoading(true);
    setCorrelationError(undefined);
    Promise.all([
      fetchTimeSeries({
        district_id: districtId,
        data_id: district?.data_id ?? undefined,
        variable_id: correlationVarA,
        start_date: startDate,
        end_date: endDate,
      }),
      fetchTimeSeries({
        district_id: districtId,
        data_id: district?.data_id ?? undefined,
        variable_id: correlationVarB,
        start_date: startDate,
        end_date: endDate,
      }),
    ])
      .then(([a, b]) => {
        if (cancelled) return;
        setCorrelationSeries({ a, b });
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) {
          setCorrelationError("Failed to load correlation data.");
          setCorrelationSeries({ a: [], b: [] });
        }
      })
      .finally(() => {
        if (!cancelled) setCorrelationLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [districtId, correlationVarA, correlationVarB, startDate, endDate, districtMap]);

  useEffect(() => {
    if (!districtId || !seasonalVariableId) return;
    let cancelled = false;
    const district = districtMap.get(districtId);
    setSeasonalLoading(true);
    setSeasonalError(undefined);
    fetchTimeSeries({
      district_id: districtId,
      data_id: district?.data_id ?? undefined,
      variable_id: seasonalVariableId,
      start_date: startDate,
      end_date: endDate,
    })
      .then((data) => {
        if (cancelled) return;
        setSeasonalSeries(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) {
          setSeasonalError("Failed to load seasonal data.");
          setSeasonalSeries([]);
        }
      })
      .finally(() => {
        if (!cancelled) setSeasonalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [districtId, seasonalVariableId, startDate, endDate, districtMap]);

  const addCompareDistrict = (id: string) => {
    if (!id || compareDistrictIds.includes(id)) return;
    if (compareDistrictIds.length >= 6) return;
    setCompareDistrictIds((prev) => [...prev, id]);
    setCompareAddId("");
  };

  const removeCompareDistrict = (id: string) => {
    setCompareDistrictIds((prev) => prev.filter((item) => item !== id));
  };

  const addExportDistrict = (id: string) => {
    if (!id || exportDistrictIds.includes(id)) return;
    setExportDistrictIds((prev) => [...prev, id]);
    setExportAddDistrictId("");
  };

  const removeExportDistrict = (id: string) => {
    setExportDistrictIds((prev) => prev.filter((item) => item !== id));
  };

  const addExportVariable = (id: string) => {
    if (!id || exportVariableIds.includes(id)) return;
    setExportVariableIds((prev) => [...prev, id]);
    setExportAddVariableId("");
  };

  const removeExportVariable = (id: string) => {
    setExportVariableIds((prev) => prev.filter((item) => item !== id));
  };

  const snapshotLayer = useSnapshotLayer(rankingVariableId, rankingDate || undefined);

  const rankedRows = useMemo(() => {
    const direction = severityDirection(rankingVariableId);
    const rows =
      snapshotLayer.data?.snapshots
        ?.map((snap) => {
          const value = toNumber(snap.value);
          if (value === undefined) return null;
          const district = districtMap.get(String(snap.district_id));
          if (provinceId && String(district?.province_id ?? "") !== provinceId) return null;
          return {
            districtId: String(snap.district_id),
            districtName: district?.district_name ?? String(snap.district_id),
            provinceId: district?.province_id,
            value,
          };
        })
        .filter(
          (row): row is {
            districtId: string;
            districtName: string;
            provinceId: string | undefined;
            value: number;
          } => row !== null,
        ) ?? [];
    return rows.sort((a: any, b: any) =>
      direction === "asc" ? a.value - b.value : b.value - a.value,
    );
  }, [snapshotLayer.data, rankingVariableId, districtMap, provinceId]);

  const rankingLabel =
    snapshotLayer.data?.resolved_date ??
    snapshotLayer.data?.latest_date ??
    snapshotLayer.data?.snapshots?.[0]?.date ??
    "";

  const correlationPoints = useMemo(() => {
    // Handle frequency mismatch: aggregate high-frequency to match low-frequency
    const seriesA = correlationSeries.a;
    const seriesB = correlationSeries.b;
    
    if (seriesA.length === 0 || seriesB.length === 0) return [];

    // Determine which series has lower frequency (fewer points)
    const isALowerFreq = seriesA.length < seriesB.length;
    const lowFreqSeries = isALowerFreq ? seriesA : seriesB;
    const highFreqSeries = isALowerFreq ? seriesB : seriesA;
    const highFreqVarId = isALowerFreq ? correlationVarB : correlationVarA;

    // If frequencies are similar (within 20% difference), use exact date matching
    const freqRatio = Math.max(seriesA.length, seriesB.length) / Math.min(seriesA.length, seriesB.length);
    if (freqRatio < 1.2) {
      // Similar frequencies - use exact date matching
      const map = new Map<string, { a?: number; b?: number }>();
      seriesA.forEach((point) => {
        map.set(point.date, { a: point.value });
      });
      seriesB.forEach((point) => {
        const row = map.get(point.date) ?? {};
        row.b = point.value;
        map.set(point.date, row);
      });
      return Array.from(map.values())
        .filter((row) => row.a !== undefined && row.b !== undefined)
        .map((row) => ({
          a: row.a as number,
          b: row.b as number,
        }));
    }

    // Different frequencies - aggregate high-frequency to match low-frequency
    const useSum = shouldUseSumAggregation(highFreqVarId);
    const result: { a: number; b: number }[] = [];

    // Calculate average interval between low-frequency points (in days)
    if (lowFreqSeries.length < 2) return [];
    
    const lowFreqDates = lowFreqSeries.map(p => new Date(p.date).getTime());
    const intervals = [];
    for (let i = 1; i < lowFreqDates.length; i++) {
      intervals.push(lowFreqDates[i] - lowFreqDates[i - 1]);
    }
    const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const windowDays = avgInterval / (1000 * 60 * 60 * 24) / 2; // Half the interval as window

    // For each low-frequency point, aggregate high-frequency points within window
    lowFreqSeries.forEach((lowFreqPoint) => {
      const lowFreqDate = new Date(lowFreqPoint.date);
      const windowStart = new Date(lowFreqDate.getTime() - windowDays * 24 * 60 * 60 * 1000);
      const windowEnd = new Date(lowFreqDate.getTime() + windowDays * 24 * 60 * 60 * 1000);

      // Find high-frequency points within window
      const matchingPoints = highFreqSeries.filter((p) => {
        const pDate = new Date(p.date);
        return pDate >= windowStart && pDate <= windowEnd;
      });

      if (matchingPoints.length > 0) {
        // Aggregate high-frequency points
        const aggregatedValue = useSum
          ? matchingPoints.reduce((sum, p) => sum + p.value, 0)
          : matchingPoints.reduce((sum, p) => sum + p.value, 0) / matchingPoints.length;

        // Store result in correct order (a, b)
        if (isALowerFreq) {
          result.push({ a: lowFreqPoint.value, b: aggregatedValue });
        } else {
          result.push({ a: aggregatedValue, b: lowFreqPoint.value });
        }
      }
    });

    return result;
  }, [correlationSeries, correlationVarA, correlationVarB]);

  const correlationValue = useMemo(() => {
    if (correlationPoints.length < 2) return null;
    const xs = correlationPoints.map((p) => p.a);
    const ys = correlationPoints.map((p) => p.b);
    const meanX = xs.reduce((acc, v) => acc + v, 0) / xs.length;
    const meanY = ys.reduce((acc, v) => acc + v, 0) / ys.length;
    const numerator = xs.reduce((acc, x, idx) => acc + (x - meanX) * (ys[idx] - meanY), 0);
    const denomX = xs.reduce((acc, x) => acc + Math.pow(x - meanX, 2), 0);
    const denomY = ys.reduce((acc, y) => acc + Math.pow(y - meanY, 2), 0);
    const denominator = Math.sqrt(denomX * denomY);
    if (!denominator) return null;
    return numerator / denominator;
  }, [correlationPoints]);



  const seasonalMonthly = useMemo(() => {
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const useSum = shouldUseSumAggregation(seasonalVariableId);
    
    if (useSum) {
      // For precipitation: group by year-month first, sum each month, then average across years
      // This gives "average monthly total rainfall" (e.g., "July typically gets 150mm")
      const monthlyTotals: Record<number, number[]> = {}; // monthIndex -> array of yearly totals
      const yearMonthSums: Record<string, number> = {}; // "2020-01" -> sum
      
      seasonalSeries.forEach((point) => {
        const date = new Date(point.date);
        if (Number.isNaN(date.getTime())) return;
        const yearMonth = `${date.getFullYear()}-${date.getMonth()}`;
        yearMonthSums[yearMonth] = (yearMonthSums[yearMonth] ?? 0) + point.value;
      });
      
      // Group monthly totals by month
      Object.entries(yearMonthSums).forEach(([key, total]) => {
        const monthIndex = parseInt(key.split("-")[1], 10);
        if (!monthlyTotals[monthIndex]) monthlyTotals[monthIndex] = [];
        monthlyTotals[monthIndex].push(total);
      });
      
      return monthNames
        .map((name, idx) => {
          const totals = monthlyTotals[idx] ?? [];
          if (!totals.length) return null;
          const mean = totals.reduce((acc, v) => acc + v, 0) / totals.length; // Avg monthly total
          const min = Math.min(...totals);
          const max = Math.max(...totals);
          return { month: name, mean, min, max, count: totals.length };
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);
    }
    
    // For non-precipitation: simple average of all values in each month
    const buckets: Record<number, number[]> = {};
    seasonalSeries.forEach((point) => {
      const date = new Date(point.date);
      if (Number.isNaN(date.getTime())) return;
      const monthIndex = date.getMonth();
      if (!buckets[monthIndex]) buckets[monthIndex] = [];
      buckets[monthIndex].push(point.value);
    });
    
    return monthNames
      .map((name, idx) => {
        const values = buckets[idx] ?? [];
        if (!values.length) return null;
        const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
        const min = Math.min(...values);
        const max = Math.max(...values);
        return { month: name, mean, min, max, count: values.length };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);
  }, [seasonalSeries, seasonalVariableId]);

  const periodAStats = useMemo(() => computeStats(periodASeries), [periodASeries]);
  const periodBStats = useMemo(() => computeStats(periodBSeries), [periodBSeries]);
  const showTotal = useMemo(() => {
    const id = temporalVariableId.toLowerCase();
    if (!selectedTemporalVariable?.unit) return false;
    return selectedTemporalVariable.unit === "mm" && (id.includes("precip") || id.includes("rain"));
  }, [selectedTemporalVariable, temporalVariableId]);
  const periodATotal = useMemo(
    () => periodASeries.reduce((acc, p) => acc + p.value, 0),
    [periodASeries],
  );
  const periodBTotal = useMemo(
    () => periodBSeries.reduce((acc, p) => acc + p.value, 0),
    [periodBSeries],
  );
  const periodChange = useMemo(() => {
    if (!periodAStats || !periodBStats) return null;
    const delta = periodBStats.mean - periodAStats.mean;
    const pct = periodAStats.mean ? (delta / periodAStats.mean) * 100 : null;
    return { delta, pct };
  }, [periodAStats, periodBStats]);

  const temporalMonthly = useMemo(() => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const useSum = shouldUseSumAggregation(temporalVariableId);
    
    const bucket = (series: TimeSeriesPoint[]) => {
      const map = new Map<number, number[]>();
      series.forEach((point) => {
        const date = new Date(point.date);
        if (Number.isNaN(date.getTime())) return;
        const month = date.getMonth();
        if (!Number.isFinite(point.value)) return;
        const list = map.get(month) ?? [];
        list.push(point.value);
        map.set(month, list);
      });
      return months.map((label, index) => {
        const values = map.get(index) ?? [];
        if (!values.length) return { label, mean: null };
        
        // For precipitation: sum all values in month (total rainfall)
        // For other variables: average
        const mean = useSum
          ? values.reduce((acc, v) => acc + v, 0) // Total for the month
          : values.reduce((acc, v) => acc + v, 0) / values.length; // Average
        return { label, mean };
      });
    };
    const a = bucket(periodASeries);
    const b = bucket(periodBSeries);
    return months.map((label, idx) => ({
      month: label,
      periodA: a[idx]?.mean ?? null,
      periodB: b[idx]?.mean ?? null,
    }));
  }, [periodASeries, periodBSeries, temporalVariableId]);

  const hasPeriodBMonthly = useMemo(() => {
    return temporalMonthly.some((row) => row.periodB !== null);
  }, [temporalMonthly]);

  const changeAnalysis = useMemo(() => {
    if (!periodAStats || !periodBStats) return null;
    const meanDiff = periodBStats.mean - periodAStats.mean;
    const minDiff = periodBStats.min - periodAStats.min;
    const maxDiff = periodBStats.max - periodAStats.max;
    const pct = periodAStats.mean ? (meanDiff / periodAStats.mean) * 100 : null;
    const worse = isWorseChange(temporalVariableId, meanDiff);
    return {
      meanDiff,
      minDiff,
      maxDiff,
      pct,
      trend: worse ? "Worsening" : "Improving",
    };
  }, [periodAStats, periodBStats, temporalVariableId]);

  /**
   * Filter baseline data to same-month as the anomaly date.
   * This is climatologically correct - January 2024 should be compared
   * to all Januaries from 1981-2010, not the entire baseline period.
   */
  const sameMonthBaselineSeries = useMemo(() => {
    if (!anomalyDate || !baselineSeries.length) return baselineSeries;
    
    const targetMonth = new Date(anomalyDate).getMonth(); // 0-11
    
    return baselineSeries.filter((point) => {
      const pointDate = new Date(point.date);
      return pointDate.getMonth() === targetMonth;
    });
  }, [baselineSeries, anomalyDate]);

  // Use same-month filtered data for anomaly statistics
  const anomalyStats = useMemo(() => computeStats(sameMonthBaselineSeries), [sameMonthBaselineSeries]);
  const anomalyPoint = useMemo(() => {
    if (anomalyCurrentValue === null) return null;
    return { value: anomalyCurrentValue };
  }, [anomalyCurrentValue]);
  const anomalyZ = useMemo(() => {
    if (!anomalyStats || !anomalyPoint) return null;
    if (anomalyStats.std === 0) return null;
    return (anomalyPoint.value - anomalyStats.mean) / anomalyStats.std;
  }, [anomalyStats, anomalyPoint]);

  const anomalySummary = useMemo(() => {
    // Use same-month filtered values for percentile calculations
    const values = sameMonthBaselineSeries.map((p) => p.value).filter((v) => Number.isFinite(v));
    if (!anomalyStats || !anomalyPoint || anomalyZ === null || !values.length) return null;
    const absZ = Math.abs(anomalyZ);
    const deviation = anomalyPoint.value - anomalyStats.mean;
    const percentile = computePercentile(values, anomalyPoint.value);
    const p25 = computeQuantile(values, 0.25);
    const p75 = computeQuantile(values, 0.75);
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    
    let status = "Normal";
    let icon = "🟢";
    let interpretation = "Current value is within normal range.";
    
    // Check if value is outside historical range
    const isOutsideRange = anomalyPoint.value < minVal || anomalyPoint.value > maxVal;
    
    if (absZ >= 3) {
      status = "Extreme";
      icon = "⚫";
      interpretation = isOutsideRange
        ? `Extreme anomaly. Current value (${anomalyPoint.value.toFixed(2)}) is ${anomalyPoint.value < minVal ? 'below' : 'above'} all historical observations. Verify data quality.`
        : "Extreme anomaly. Crisis-level conditions.";
    } else if (absZ >= 2) {
      status = "Severe";
      icon = "🔴";
      interpretation = isOutsideRange
        ? `Severe anomaly. Current value is outside historical range (${minVal.toFixed(2)} to ${maxVal.toFixed(2)}). Verify data quality.`
        : "Significant anomaly. Immediate attention required.";
    } else if (absZ >= 1) {
      status = "Moderate";
      icon = "🟡";
      interpretation = "Noticeable deviation from normal conditions.";
    }
    return {
      deviation,
      percentile,
      status,
      icon,
      interpretation,
      min: minVal,
      max: maxVal,
      p25,
      p75,
      isOutsideRange,
    };
  }, [sameMonthBaselineSeries, anomalyStats, anomalyPoint, anomalyZ]);

  const anomalyMarkerLeft = useMemo(() => {
    if (!anomalySummary || !anomalyPoint) return 50;
    const range = anomalySummary.max - anomalySummary.min;
    if (!range) return 50;
    const pct = ((anomalyPoint.value - anomalySummary.min) / range) * 100;
    return Math.min(100, Math.max(0, pct));
  }, [anomalySummary, anomalyPoint]);

  const hasPeriodAData = periodASeries.length > 0;
  const hasPeriodBData = periodBSeries.length > 0;

  const handleExport = async () => {
    if (!exportDistrictIds.length || !exportVariableIds.length) return;
    setExportLoading(true);
    try {
      const rows: string[] = ["district_id,district_name,variable_id,date,value"];
      for (const dId of exportDistrictIds) {
        const district = districtMap.get(dId);
        for (const vId of exportVariableIds) {
          const data = await fetchTimeSeries({
            district_id: dId,
            data_id: district?.data_id ?? undefined,
            variable_id: vId,
            start_date: startDate,
            end_date: endDate,
          });
          data.forEach((point) => {
            rows.push(
              `${dId},"${district?.district_name ?? dId}",${vId},${point.date},${point.value}`,
            );
          });
        }
      }
      const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "analytics-export.csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } finally {
      setExportLoading(false);
    }
  };

  const addsDistrict = activeTab === "compare" || activeTab === "export";
  const stripVariableId =
    activeTab === "compare"
      ? compareVariableId
      : activeTab === "temporal"
        ? temporalVariableId
        : activeTab === "rankings"
          ? rankingVariableId
          : activeTab === "correlation"
            ? correlationVarA
            : activeTab === "seasonal"
              ? seasonalVariableId
              : activeTab === "export"
                ? ""
                : variableId;

  const setStripVariable = (id: string) => {
    if (activeTab === "compare") setCompareVariableId(id);
    else if (activeTab === "temporal") setTemporalVariableId(id);
    else if (activeTab === "rankings") setRankingVariableId(id);
    else if (activeTab === "correlation") setCorrelationVarA(id);
    else if (activeTab === "seasonal") setSeasonalVariableId(id);
    else if (activeTab === "export") addExportVariable(id);
    else setVariableId(id);
  };

  const selectedChips =
    activeTab === "compare"
      ? compareDistrictIds.map((id) => ({
          key: `district-${id}`,
          label: districtMap.get(id)?.district_name ?? id,
          remove: () => removeCompareDistrict(id),
        }))
      : activeTab === "export"
        ? [
            ...exportDistrictIds.map((id) => ({
              key: `district-${id}`,
              label: districtMap.get(id)?.district_name ?? id,
              remove: () => removeExportDistrict(id),
            })),
            ...exportVariableIds.map((id) => ({
              key: `variable-${id}`,
              label: variableOptions.find((option) => option.id === id)?.name ?? id,
              remove: () => removeExportVariable(id),
            })),
          ]
        : [];

  const provinceName =
    provinces.find((province) => String(province.province_id) === provinceId)?.province_name ??
    "All provinces";

  return (
    <DashboardShell pageTitle="Analytics">
      <div className="analytics-page">
        <section className="analytics-intro module-card">
          <div>
            <p className="module-card__eyebrow">Climate analytics · Pakistan</p>
            <h2>Explore climate patterns with confidence</h2>
            <p className="analytics-intro__description">
              See how climate conditions change over time, how districts differ, and how measures relate to one another.
            </p>
          </div>
          <div className="analytics-intro__steps" aria-label="How to use analytics">
            <span><b>1</b> Choose an analysis</span>
            <span><b>2</b> Select places or measures</span>
            <span><b>3</b> Explore the results</span>
          </div>
        </section>

        <section className="analytics-controls" aria-label="Analysis controls">
          <div className="analytics-controls__field">
            <span>Analysis</span>
            <AnalyticsSelect
              value={activeTab}
              ariaLabel="Analysis"
              options={ANALYSIS_SECTIONS.map((section) => ({
                value: section.id,
                label: section.label,
              }))}
              onChange={(value) => setActiveTab(value as TabId)}
            />
          </div>

          <div className="analytics-controls__field">
            <span>Province</span>
            <AnalyticsSelect
              value={provinceId}
              ariaLabel="Province"
              options={[
                { value: "", label: "All provinces" },
                ...provinces.map((province) => ({
                  value: String(province.province_id),
                  label: province.province_name,
                })),
              ]}
              onChange={setProvinceId}
            />
          </div>

          <div className="analytics-controls__field">
            <span>District</span>
            <AnalyticsSelect
              value={addsDistrict ? "" : districtId}
              placeholder={addsDistrict ? "Add district" : "Select district"}
              ariaLabel="District"
              disabled={activeTab === "compare" && (compareLoading || compareDistrictIds.length >= 6)}
              options={(addsDistrict
                ? filteredDistricts.filter((district) => {
                    const id = String(district.district_id);
                    return activeTab === "compare"
                      ? !compareDistrictIds.includes(id)
                      : !exportDistrictIds.includes(id);
                  })
                : filteredDistricts
              ).map((district) => ({
                value: String(district.district_id),
                label: district.district_name,
              }))}
              onChange={(value) => {
                if (activeTab === "compare") addCompareDistrict(value);
                else if (activeTab === "export") addExportDistrict(value);
                else setDistrictId(value);
              }}
            />
          </div>

          {selectedChips.length > 0 ? (
            <div className="analytics-controls__field analytics-controls__field--chips">
              <span>Selected</span>
              <div className="analytics-chips">
                {selectedChips.map((chip) => (
                  <button key={chip.key} type="button" className="chip chip--active" onClick={chip.remove}>
                    {chip.label} ×
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="analytics-controls__field">
            <span>{activeTab === "export" ? "Variables" : "Variable"}</span>
            <AnalyticsSelect
              value={activeTab === "export" ? "" : stripVariableId}
              placeholder={activeTab === "export" ? "Add variable" : "Select variable"}
              ariaLabel={activeTab === "export" ? "Variables" : "Variable"}
              options={(activeTab === "export"
                ? variableOptions.filter((option) => !exportVariableIds.includes(option.id))
                : variableOptions
              ).map((option) => ({ value: option.id, label: option.name }))}
              onChange={setStripVariable}
            />
          </div>

          {activeTab === "correlation" ? (
            <div className="analytics-controls__field">
              <span>Variable B</span>
              <AnalyticsSelect
                value={correlationVarB}
                ariaLabel="Variable B"
                options={variableOptions.map((option) => ({ value: option.id, label: option.name }))}
                onChange={setCorrelationVarB}
              />
            </div>
          ) : null}

          <div className="analytics-controls__field">
            <span>Time range</span>
            <AnalyticsSelect
              value={rangePreset}
              ariaLabel="Time range"
              options={RANGE_OPTIONS.map((option) => ({ value: option.id, label: option.label }))}
              onChange={(value) => setRangePreset(value as RangePreset)}
            />
          </div>
        </section>

        {activeTab === "timeseries" && (
          <section id="analytics-section-timeseries" className="module-card analytics-card analytics-section analytics-result" tabIndex={-1}>
            <div className="analytics-grid">
              <div className="analytics-main-column">
                <TabBar
                  items={[{ value: "graph", label: "Graph", icon: BarChart3 }]}
                  value="graph"
                  onChange={() => undefined}
                />

                  <div className="analytics-chart">
                    {singleLoading ? (
                      <p className="analytics-muted">Loading time series…</p>
                    ) : singleError ? (
                      <p className="analytics-muted">{singleError}</p>
                    ) : sortedSingleSeries.length === 0 ? (
                      <p className="analytics-muted">No data available for this selection.</p>
                    ) : (
                      <ResponsiveContainer width="100%" height={400}>
                        <LineChart data={sortedSingleSeries} margin={{ bottom: 52 }}>
                          <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                          <XAxis dataKey="date" tick={<ChartXAxisTick mode="monthYear" />} interval="preserveStartEnd" tickMargin={4} />
                          <YAxis />
                          <Tooltip
                            labelFormatter={(label) => format(new Date(label as string), "MMM d, yyyy")}
                            formatter={(value: any) => [
                              `${Number(value).toFixed(2)} ${selectedVariable?.unit ?? ""}`.trim(),
                              selectedVariable?.name ?? "Value",
                            ]}
                          />
                          <Line type="monotone" dataKey="value" stroke="#6366f1" strokeWidth={2} dot={false} />
                        </LineChart>
                      </ResponsiveContainer>
                    )}
                  </div>
              </div>

              <div className="analytics-stats">
                <h4>Statistics</h4>
                <div className="analytics-stats__grid">
                  <div>
                    <span>Mean</span>
                    <strong>{singleStats ? singleStats.mean.toFixed(2) : "—"}</strong>
                  </div>
                  <div>
                    <span>Std Dev</span>
                    <strong>{singleStats ? singleStats.std.toFixed(2) : "—"}</strong>
                  </div>
                  <div>
                    <span>Min</span>
                    <strong>{singleStats ? singleStats.min.toFixed(2) : "—"}</strong>
                  </div>
                  <div>
                    <span>Max</span>
                    <strong>{singleStats ? singleStats.max.toFixed(2) : "—"}</strong>
                  </div>
                  <div>
                    <span>Trend / yr</span>
                    <strong>{formatTrend(singleTrend)}</strong>
                  </div>
                  <div>
                    <span>Variable</span>
                    <strong>{selectedVariable?.name ?? "—"}</strong>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "compare" && (
          <section id="analytics-section-compare" className="module-card analytics-card analytics-section analytics-result" tabIndex={-1}>
            {compareLoading ? (
              <div className="analytics-skeleton">
                <div className="analytics-skeleton__row" />
                <div className="analytics-skeleton__row" />
                <div className="analytics-skeleton__row" />
                <p>
                  Loading district {compareProgress.current} of {compareProgress.total}…
                </p>
              </div>
            ) : compareDistrictIds.length === 0 ? (
              <p className="analytics-muted">Select at least one district to compare.</p>
            ) : (
              <>
                <div className="analytics-chart">
                  <ResponsiveContainer width="100%" height={280}>
                    <LineChart data={compareChartData} margin={{ bottom: 52 }}>
                      <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                      <XAxis dataKey="date" tick={<ChartXAxisTick mode="monthYear" />} interval="preserveStartEnd" tickMargin={4} />
                      <YAxis />
                      <Tooltip
                        labelFormatter={(label) => format(new Date(label as string), "MMM d, yyyy")}
                      />
                      {compareDistrictIds.map((id, idx) => (
                        <Line
                          key={id}
                          type="monotone"
                          dataKey={id}
                          name={districtMap.get(id)?.district_name ?? id}
                          stroke={COLORS[idx % COLORS.length]}
                          strokeWidth={2}
                          dot={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="analytics-table__wrap">
                  <table className="analytics-table">
                    <thead>
                      <tr>
                        <th>District</th>
                        <th>Current</th>
                        <th>Avg</th>
                        <th>Min</th>
                        <th>Max</th>
                        <th>Trend/yr</th>
                      </tr>
                    </thead>
                    <tbody>
                      {compareRows.map((row) => (
                        <tr key={row.id}>
                          <td>{districtMap.get(row.id)?.district_name ?? row.id}</td>
                          <td 
                            className={row.staleness.level === "critical" || row.staleness.level === "warning" ? "analytics-stale" : ""}
                            title={row.latestDate ? `Data from ${row.latestDate}` : "No date available"}
                          >
                            {row.latest !== undefined ? row.latest.toFixed(2) : "—"}
                            {row.staleness.label && (
                              <span className="analytics-stale-label">{row.staleness.label}</span>
                            )}
                          </td>
                          <td>{row.stats ? row.stats.mean.toFixed(2) : "—"}</td>
                          <td>{row.stats ? row.stats.min.toFixed(2) : "—"}</td>
                          <td>{row.stats ? row.stats.max.toFixed(2) : "—"}</td>
                          <td>{formatTrend(row.trend)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="analytics-muted">
                    Variable: {selectedCompareVariable?.name ?? compareVariableId}
                  </p>
                </div>
              </>
            )}
          </section>
        )}

        {activeTab === "temporal" && (
          <>
            <section id="analytics-section-temporal" className="module-card analytics-card analytics-section analytics-result" tabIndex={-1}>
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Temporal</p>
                  <h3>Period-to-period comparison</h3>
                  <p className="module-card__meta">Compare two time windows for one district.</p>
                </div>
              </header>
              <div className="analytics-filters">
                <div className="dashboard-filters__group">
                  <span className="dashboard-filters__label">Period A</span>
                  <div className="analytics-date-range">
                    <input
                      type="date"
                      value={periodAStart}
                      onChange={(event) => setPeriodAStart(event.target.value)}
                    />
                    <span>to</span>
                    <input
                      type="date"
                      value={periodAEnd}
                      onChange={(event) => setPeriodAEnd(event.target.value)}
                    />
                  </div>
                </div>
                <div className="dashboard-filters__group">
                  <span className="dashboard-filters__label">Period B</span>
                  <div className="analytics-date-range">
                    <input
                      type="date"
                      value={periodBStart}
                      onChange={(event) => setPeriodBStart(event.target.value)}
                    />
                    <span>to</span>
                    <input
                      type="date"
                      value={periodBEnd}
                      onChange={(event) => setPeriodBEnd(event.target.value)}
                    />
                  </div>
                </div>
                <div className="dashboard-filters__group">
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      const year = new Date().getFullYear();
                      setPeriodAStart(`${year - 1}-01-01`);
                      setPeriodAEnd(`${year - 1}-12-31`);
                      setPeriodBStart(`${year}-01-01`);
                      setPeriodBEnd(`${year}-12-31`);
                    }}
                  >
                    This year vs last year
                  </button>
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      const year = new Date().getFullYear();
                      const decadeStart = Math.floor(year / 10) * 10;
                      setPeriodAStart(`${decadeStart - 10}-01-01`);
                      setPeriodAEnd(`${decadeStart - 1}-12-31`);
                      setPeriodBStart(`${decadeStart}-01-01`);
                      setPeriodBEnd(`${decadeStart + 9}-12-31`);
                    }}
                  >
                    Current decade vs previous
                  </button>
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      setPeriodAStart("1981-01-01");
                      setPeriodAEnd("1981-12-31");
                      setPeriodBStart("2020-01-01");
                      setPeriodBEnd("2020-12-31");
                    }}
                  >
                    1981 vs 2020
                  </button>
                </div>
              </div>

              <div className="analytics-grid">
                <div className="analytics-chart">
                  {temporalLoading ? (
                    <p className="analytics-muted">Loading comparison…</p>
                  ) : temporalError ? (
                    <p className="analytics-muted">{temporalError}</p>
                  ) : (
                    <>
                      {!hasPeriodBData && hasPeriodAData && (
                        <p className="analytics-muted">
                          No data returned for Period B. Try a different range or variable.
                        </p>
                      )}
                      {hasPeriodBData && !hasPeriodBMonthly && (
                        <p className="analytics-muted">
                          Period B has data, but no valid monthly points to plot. Try a shorter range.
                        </p>
                      )}
                      <ResponsiveContainer width="100%" height={320}>
                        <LineChart data={temporalMonthly}>
                          <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                          <XAxis dataKey="month" />
                          <YAxis />
                          <Tooltip />
                          <Legend />
                          <Line
                            type="monotone"
                            dataKey="periodA"
                            stroke="#2563eb"
                            strokeWidth={2}
                            dot={{ r: 3 }}
                            connectNulls
                            name={`Period A (${new Date(periodAStart).getFullYear()})`}
                          />
                          <Line
                            type="monotone"
                            dataKey="periodB"
                            stroke="#16a34a"
                            strokeWidth={2}
                            dot={{ r: 3 }}
                            connectNulls
                            name={`Period B (${new Date(periodBStart).getFullYear()})`}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </>
                  )}
                </div>

                <div className="analytics-stats temporal-summary-card">
                  <h4>Summary</h4>
                  <div className="analytics-stats__grid">
                    <div>
                      <span>Period A mean</span>
                      <strong>{periodAStats ? periodAStats.mean.toFixed(2) : "—"}</strong>
                    </div>
                    <div>
                      <span>Period B mean</span>
                      <strong>{periodBStats ? periodBStats.mean.toFixed(2) : "—"}</strong>
                    </div>
                    <div>
                      <span>Period A min</span>
                      <strong>{periodAStats ? periodAStats.min.toFixed(2) : "—"}</strong>
                    </div>
                    <div>
                      <span>Period B min</span>
                      <strong>{periodBStats ? periodBStats.min.toFixed(2) : "—"}</strong>
                    </div>
                    <div>
                      <span>Period A max</span>
                      <strong>{periodAStats ? periodAStats.max.toFixed(2) : "—"}</strong>
                    </div>
                    <div>
                      <span>Period B max</span>
                      <strong>{periodBStats ? periodBStats.max.toFixed(2) : "—"}</strong>
                    </div>
                  </div>
                  <div className="temporal-change">
                    <h4>Change analysis</h4>
                    {changeAnalysis ? (
                      <ul>
                        <li>
                          Mean: {changeAnalysis.meanDiff.toFixed(2)}{" "}
                          {selectedTemporalVariable?.unit ?? ""}{" "}
                          {changeAnalysis.pct !== null ? `(${changeAnalysis.pct.toFixed(1)}%)` : ""}
                        </li>
                        <li>Trend: {changeAnalysis.trend}</li>
                        <li>Min: {changeAnalysis.minDiff.toFixed(2)}</li>
                        <li>Max: {changeAnalysis.maxDiff.toFixed(2)}</li>
                      </ul>
                    ) : (
                      <p className="analytics-muted">Select two valid periods.</p>
                    )}
                  </div>
                </div>
              </div>
            </section>

            <section className="module-card analytics-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Anomaly</p>
                  <h3>Anomaly analysis</h3>
                  <p className="module-card__meta">
                    Compare current value to a historical baseline.
                  </p>
                </div>
              </header>
              <div className="analytics-filters">
                <div className="dashboard-filters__group">
                  <span className="dashboard-filters__label">Baseline start year</span>
                  <input
                    type="number"
                    value={baselineStartYear}
                    onChange={(event) => setBaselineStartYear(Number(event.target.value))}
                    min={1900}
                    max={baselineEndYear}
                  />
                </div>
                <div className="dashboard-filters__group">
                  <span className="dashboard-filters__label">Baseline end year</span>
                  <input
                    type="number"
                    value={baselineEndYear}
                    onChange={(event) => setBaselineEndYear(Number(event.target.value))}
                    min={baselineStartYear}
                    max={new Date().getFullYear()}
                  />
                </div>
                <div className="dashboard-filters__group">
                  <span className="dashboard-filters__label">Current date</span>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <input
                      type="date"
                      value={anomalyDate}
                      onChange={(event) => setAnomalyDate(event.target.value)}
                      style={{ flex: 1 }}
                    />
                    <button
                      type="button"
                      className="chip"
                      onClick={() => {
                        // Use latest available date (5 days ago to account for ERA5-Land lag)
                        const d = new Date();
                        d.setDate(d.getDate() - 5);
                        setAnomalyDate(d.toISOString().split('T')[0]);
                      }}
                      title="Use latest available date (accounts for ERA5-Land ~5 day lag)"
                      style={{ whiteSpace: 'nowrap', fontSize: '0.75rem' }}
                    >
                      Latest
                    </button>
                  </div>
                  <p className="text-xs" style={{ marginTop: '0.25rem', color: '#3b82f6', fontWeight: 500 }}>
                    ℹ️ ERA5-Land data has ~5 day processing lag. Latest available: {(() => {
                      const d = new Date();
                      d.setDate(d.getDate() - 5);
                      return format(d, 'MMM d, yyyy');
                    })()}
                  </p>
                </div>
                <div className="dashboard-filters__group">
                  <button
                    type="button"
                    className="button-primary"
                    onClick={() => setAnomalyRun((value) => value + 1)}
                  >
                    Calculate anomaly
                  </button>
                </div>
              </div>

              <div className="analytics-grid">
                <div className="analytics-chart">
                  <h4>Distribution Analysis</h4>
                  {anomalyLoading ? (
                    <p className="analytics-muted">Loading baseline…</p>
                  ) : anomalyError ? (
                    <p className="analytics-muted">{anomalyError}</p>
                  ) : anomalySummary && anomalyStats && anomalyPoint && sameMonthBaselineSeries.length > 0 ? (
                    <>
                      <ResponsiveContainer width="100%" height={300}>
                        <BarChart
                          data={(() => {
                            const values = sameMonthBaselineSeries.map(p => p.value).filter(v => Number.isFinite(v));
                            const min = anomalySummary.min;
                            const max = anomalySummary.max;
                            const range = max - min;
                            const binCount = Math.min(20, Math.ceil(Math.sqrt(values.length)));
                            const binWidth = range / binCount;
                            
                            const bins: Array<{ range: string; rangeLabel: string; binMin: number; binMax: number; count: number; isCurrentBin: boolean }> = [];
                            for (let i = 0; i < binCount; i++) {
                              const binMin = min + i * binWidth;
                              const binMax = binMin + binWidth;
                              const count = values.filter(v => v >= binMin && (i === binCount - 1 ? v <= binMax : v < binMax)).length;
                              const isCurrentBin = anomalyPoint.value >= binMin && (i === binCount - 1 ? anomalyPoint.value <= binMax : anomalyPoint.value < binMax);
                              bins.push({
                                range: `${binMin.toFixed(1)}`,
                                rangeLabel: `${binMin.toFixed(1)}-${binMax.toFixed(1)}`,
                                binMin,
                                binMax,
                                count,
                                isCurrentBin
                              });
                            }
                            return bins;
                          })()}
                          margin={{ top: 10, right: 10, left: 0, bottom: 20 }}
                        >
                          <CartesianGrid strokeDasharray="3 3" opacity={0.1} />
                          <XAxis 
                            dataKey="range" 
                            tick={{ fontSize: 11 }}
                            angle={-45}
                            textAnchor="end"
                            height={60}
                            label={{ value: selectedTemporalVariable?.unit ? `Value (${selectedTemporalVariable.unit})` : 'Value', position: 'bottom', offset: 0 }}
                          />
                          <YAxis 
                            tick={{ fontSize: 11 }}
                            label={{ value: 'Frequency', angle: -90, position: 'insideLeft' }}
                          />
                          <Tooltip 
                            content={({ active, payload }) => {
                              if (!active || !payload?.length) return null;
                              const data = payload[0].payload;
                              return (
                                <div className="analytics-tooltip">
                                  <p style={{ fontWeight: 600 }}>
                                    Range: {data.rangeLabel || data.range}{selectedTemporalVariable?.unit ?? ""}
                                  </p>
                                  <p>Count: {data.count} observations</p>
                                  {data.isCurrentBin && (
                                    <>
                                      <div style={{ borderTop: '1px solid #ddd', marginTop: '0.5rem', paddingTop: '0.5rem' }}>
                                        <p style={{ color: '#ef4444', fontWeight: 700, fontSize: '1.1rem' }}>
                                          ★ CURRENT VALUE
                                        </p>
                                        <p style={{ fontWeight: 600, fontSize: '1.2rem' }}>
                                          {anomalyPoint.value.toFixed(1)}{selectedTemporalVariable?.unit ?? ""}
                                        </p>
                                        <p style={{ fontSize: '0.85rem', opacity: 0.8 }}>
                                          Falls in this bin
                                        </p>
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            }}
                          />
                          <Bar 
                            dataKey="count" 
                            fill="#3b82f6"
                            opacity={0.7}
                            shape={(props: any) => {
                              const { fill, x, y, width, height, payload } = props;
                              return (
                                <rect
                                  x={x}
                                  y={y}
                                  width={width}
                                  height={height}
                                  fill={payload.isCurrentBin ? '#ef4444' : fill}
                                  opacity={payload.isCurrentBin ? 0.9 : 0.6}
                                />
                              );
                            }}
                          />
                        </BarChart>
                      </ResponsiveContainer>
                      <div style={{ marginTop: '0.75rem', padding: '0.75rem', backgroundColor: 'rgba(239, 68, 68, 0.1)', borderRadius: '6px', textAlign: 'center' }}>
                        <p style={{ fontWeight: 600, color: '#ef4444', marginBottom: '0.25rem' }}>
                          ★ Current Value: {anomalyPoint.value.toFixed(1)}{selectedTemporalVariable?.unit ?? ""}
                        </p>
                        <p className="text-xs" style={{ opacity: 0.8 }}>
                          Red bar shows which bin contains this value in the historical distribution
                        </p>
                      </div>
                    </>
                  ) : (
                    <p className="analytics-muted">Select a baseline and date.</p>
                  )}
                </div>

                <div className="analytics-stats temporal-summary-card">
                  <h4>Anomaly Summary</h4>
                  {anomalyDate && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400 mb-2">
                      ✓ Comparing {format(new Date(anomalyDate), "MMMM d, yyyy")} to historical {format(new Date(anomalyDate), "MMMM")} values ({baselineStartYear}-{baselineEndYear})
                    </p>
                  )}
                  
                  {/* Simple 3-row display */}
                  <div style={{ display: 'grid', gap: '1rem', marginBottom: '1.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.75rem', backgroundColor: 'rgba(59, 130, 246, 0.1)', borderRadius: '6px' }}>
                      <span style={{ fontWeight: 500 }}>Normal ({anomalyDate ? format(new Date(anomalyDate), "MMM") : "baseline"} average)</span>
                      <strong style={{ fontSize: '1.1rem' }}>
                        {anomalyStats ? `${anomalyStats.mean.toFixed(1)} ${selectedTemporalVariable?.unit ?? ""}` : "—"}
                      </strong>
                    </div>
                    
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.75rem', backgroundColor: 'rgba(239, 68, 68, 0.1)', borderRadius: '6px' }}>
                      <span style={{ fontWeight: 500 }}>Current value ({anomalyDate ? format(new Date(anomalyDate), "MMM d, yyyy") : ""})</span>
                      <strong style={{ fontSize: '1.1rem', color: anomalyZ && Math.abs(anomalyZ) >= 2 ? '#ef4444' : 'inherit' }}>
                        {anomalyPoint ? `${anomalyPoint.value.toFixed(1)} ${selectedTemporalVariable?.unit ?? ""}` : "—"}
                      </strong>
                    </div>
                    
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '0.75rem', backgroundColor: 'rgba(16, 185, 129, 0.1)', borderRadius: '6px' }}>
                      <span style={{ fontWeight: 500 }}>Difference</span>
                      <strong style={{ 
                        fontSize: '1.25rem', 
                        color: anomalySummary?.deviation && anomalySummary.deviation > 0 ? '#ef4444' : 
                               anomalySummary?.deviation && anomalySummary.deviation < 0 ? '#3b82f6' : 'inherit'
                      }}>
                        {anomalySummary ? 
                          `${anomalySummary.deviation >= 0 ? '+' : ''}${anomalySummary.deviation.toFixed(1)} ${selectedTemporalVariable?.unit ?? ""}` 
                          : "—"}
                        {anomalySummary && anomalySummary.deviation !== 0 && (
                          <span style={{ fontSize: '0.9rem', marginLeft: '0.5rem' }}>
                            ({anomalySummary.deviation > 0 ? 'warmer' : 'cooler'})
                          </span>
                        )}
                      </strong>
                    </div>
                  </div>

                  {/* Status Only */}
                  {anomalySummary && (
                    <div style={{ padding: '1.5rem', backgroundColor: 'rgba(0,0,0,0.03)', borderRadius: '8px', marginBottom: '1rem', textAlign: 'center' }}>
                      <p style={{ fontSize: '0.875rem', opacity: 0.7, marginBottom: '0.5rem' }}>Status</p>
                      <p style={{ 
                        fontSize: '1.5rem', 
                        fontWeight: 700,
                        color: anomalySummary.status === 'Extreme' ? '#000' :
                               anomalySummary.status === 'Severe' ? '#ef4444' :
                               anomalySummary.status === 'Moderate' ? '#f59e0b' : '#10b981'
                      }}>
                        {anomalySummary.icon} {anomalySummary.status}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </section>
          </>
        )}

        {activeTab === "rankings" && (
          <section id="analytics-section-rankings" className="module-card analytics-card analytics-section analytics-result" tabIndex={-1}>
            <div className="analytics-result__meta">
              <label>
                <span>Snapshot date</span>
                <input
                  type="date"
                  value={rankingDate}
                  onChange={(event) => setRankingDate(event.target.value)}
                />
              </label>
              <span className="analytics-range__value">
                {rankingLabel ? format(new Date(rankingLabel), "MMM d, yyyy") : "Latest"}
              </span>
            </div>

            {snapshotLayer.loading ? (
              <p className="analytics-muted">Loading rankings…</p>
            ) : snapshotLayer.error ? (
              <p className="analytics-muted">{snapshotLayer.error}</p>
            ) : rankedRows.length === 0 ? (
              <p className="analytics-muted">No snapshot data available for this date.</p>
            ) : (
              <>
                <p className="analytics-muted">{rankLabel(rankingVariableId)}</p>
                <div className="analytics-table__wrap">
                  <table className="analytics-table">
                    <thead>
                      <tr>
                        <th>Rank</th>
                        <th>District</th>
                        <th>
                          Value{selectedRankingVariable?.unit ? ` (${selectedRankingVariable.unit})` : ""}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rankedRows.map((row, idx) => (
                        <tr key={row.districtId}>
                          <td>{idx + 1}</td>
                          <td>{row.districtName}</td>
                          <td>
                            {row.value.toFixed(2)}
                            {selectedRankingVariable?.unit ? ` ${selectedRankingVariable.unit}` : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        {activeTab === "correlation" && (
          <section id="analytics-section-correlation" className="module-card analytics-card analytics-section analytics-result" tabIndex={-1}>
            {correlationLoading ? (
              <p className="analytics-muted">Loading correlation…</p>
            ) : correlationError ? (
              <p className="analytics-muted">{correlationError}</p>
            ) : correlationPoints.length === 0 ? (
              <p className="analytics-muted">No overlapping dates to correlate.</p>
            ) : (
              <>
                <div className="analytics-chart">
                  <ResponsiveContainer width="100%" height={400}>
                    <ScatterChart margin={{ top: 20, right: 30, bottom: 60, left: 60 }}>
                      <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.3} />
                      <XAxis
                        type="number"
                        dataKey="a"
                        name={selectedCorrelationA?.name ?? "Variable A"}
                        label={{ 
                          value: `${selectedCorrelationA?.name ?? "Variable A"}${selectedCorrelationA?.unit ? ` (${selectedCorrelationA.unit})` : ""}`, 
                          position: 'bottom',
                          offset: 40,
                          style: { fontSize: 14, fontWeight: 500 }
                        }}
                        tick={{ fontSize: 12 }}
                      />
                      <YAxis
                        type="number"
                        dataKey="b"
                        name={selectedCorrelationB?.name ?? "Variable B"}
                        label={{ 
                          value: `${selectedCorrelationB?.name ?? "Variable B"}${selectedCorrelationB?.unit ? ` (${selectedCorrelationB.unit})` : ""}`, 
                          angle: -90, 
                          position: 'left',
                          offset: 40,
                          style: { fontSize: 14, fontWeight: 500 }
                        }}
                        tick={{ fontSize: 12 }}
                      />
                      <Tooltip
                        cursor={{ strokeDasharray: "3 3" }}
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null;
                          const point = payload[0].payload;
                          return (
                            <div className="analytics-tooltip">
                              <p style={{ fontWeight: 600, marginBottom: '0.5rem' }}>Data Point</p>
                              <p>{selectedCorrelationA?.name ?? "Variable A"}: <strong>{point.a.toFixed(2)}</strong></p>
                              <p>{selectedCorrelationB?.name ?? "Variable B"}: <strong>{point.b.toFixed(2)}</strong></p>
                            </div>
                          );
                        }}
                      />
                      {/* Scatter points with larger size */}
                      <Scatter
                        name="Data"
                        data={correlationPoints}
                        fill="#3b82f6"
                        shape="circle"
                        r={6}
                        opacity={0.7}
                      />
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>
                <div style={{ padding: '1rem', backgroundColor: 'rgba(0,0,0,0.03)', borderRadius: '8px', marginTop: '1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <p style={{ fontSize: '0.875rem', opacity: 0.7, marginBottom: '0.25rem' }}>Correlation Coefficient</p>
                      <p style={{ fontSize: '1.5rem', fontWeight: 700 }}>
                        <strong style={{
                          color: correlationValue !== null
                            ? Math.abs(correlationValue) > 0.7
                              ? '#10b981'
                              : Math.abs(correlationValue) > 0.4
                                ? '#f59e0b'
                                : '#6b7280'
                            : 'inherit'
                        }}>
                          r = {correlationValue !== null ? correlationValue.toFixed(3) : "—"}
                        </strong>
                      </p>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <p style={{ fontSize: '0.875rem', opacity: 0.7, marginBottom: '0.25rem' }}>Strength</p>
                      <p style={{ fontSize: '1.25rem', fontWeight: 600 }}>
                        {correlationValue !== null && (
                          <>
                            {Math.abs(correlationValue) > 0.7
                              ? "🟢 Strong"
                              : Math.abs(correlationValue) > 0.4
                                ? "🟡 Moderate"
                                : "⚪ Weak"}{" "}
                            {correlationValue >= 0 ? "↗️" : "↘️"}
                          </>
                        )}
                      </p>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <p style={{ fontSize: '0.875rem', opacity: 0.7, marginBottom: '0.25rem' }}>Data Points</p>
                      <p style={{ fontSize: '1.25rem', fontWeight: 600 }}>
                        {correlationPoints.length}
                      </p>
                    </div>
                  </div>
                  <p className="text-xs" style={{ marginTop: '0.75rem', opacity: 0.8 }}>
                    {correlationValue !== null && (
                      correlationValue >= 0 
                        ? `Positive relationship: When ${selectedCorrelationA?.name ?? "Variable A"} increases, ${selectedCorrelationB?.name ?? "Variable B"} tends to increase.`
                        : `Negative relationship: When ${selectedCorrelationA?.name ?? "Variable A"} increases, ${selectedCorrelationB?.name ?? "Variable B"} tends to decrease.`
                    )}
                  </p>
                </div>
              </>
            )}
          </section>
        )}

        {activeTab === "seasonal" && (
          <section id="analytics-section-seasonal" className="module-card analytics-card analytics-section analytics-result" tabIndex={-1}>
            {seasonalLoading ? (
              <p className="analytics-muted">Loading seasonal summary…</p>
            ) : seasonalError ? (
              <p className="analytics-muted">{seasonalError}</p>
            ) : seasonalMonthly.length === 0 ? (
              <p className="analytics-muted">No seasonal data available.</p>
            ) : (
              <>
                <div className="analytics-chart">
                  <ResponsiveContainer width="100%" height={260}>
                    <LineChart data={seasonalMonthly}>
                      <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                      <XAxis dataKey="month" />
                      <YAxis />
                      <Tooltip />
                      <Line type="monotone" dataKey="mean" stroke="#6366f1" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="analytics-table__wrap">
                  <table className="analytics-table">
                    <thead>
                      <tr>
                        <th>Month</th>
                        <th>Mean</th>
                        <th>Min</th>
                        <th>Max</th>
                      </tr>
                    </thead>
                    <tbody>
                      {seasonalMonthly.map((row) => (
                        <tr key={row.month}>
                          <td>{row.month}</td>
                          <td>{row.mean.toFixed(2)}</td>
                          <td>{row.min.toFixed(2)}</td>
                          <td>{row.max.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        {activeTab === "export" && (
          <section id="analytics-section-export" className="module-card analytics-card analytics-section analytics-result" tabIndex={-1}>
            <div className="analytics-export">
              <div>
                <span>Province</span>
                <strong>{provinceName}</strong>
              </div>
              <div>
                <span>Districts</span>
                <strong>
                  {exportDistrictIds.length
                    ? exportDistrictIds.map((id) => districtMap.get(id)?.district_name ?? id).join(", ")
                    : "None selected"}
                </strong>
              </div>
              <div>
                <span>Variables</span>
                <strong>
                  {exportVariableIds.length
                    ? exportVariableIds
                        .map((id) => variableOptions.find((option) => option.id === id)?.name ?? id)
                        .join(", ")
                    : "None selected"}
                </strong>
              </div>
              <div>
                <span>Time range</span>
                <strong>{RANGE_OPTIONS.find((option) => option.id === rangePreset)?.label ?? "1 yr"}</strong>
              </div>
            </div>
            <button
              type="button"
              className="button-secondary"
              onClick={handleExport}
              disabled={exportLoading || !exportDistrictIds.length || !exportVariableIds.length}
            >
              {exportLoading ? "Generating CSV…" : "Download CSV"}
            </button>
            <p className="analytics-muted">
              The file uses the districts, variables, and time range selected above.
            </p>
          </section>
        )}
      </div>
    </DashboardShell>
  );
};

export default AnalyticsPage;
