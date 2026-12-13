import { useEffect, useMemo, useRef, useState } from "react";
import type { DistrictDetail } from "../../types/regions";
import type { DistrictOption, TimeSeriesPoint } from "../../types/timeseries";
import { useExploreState, type ExploreState } from "../../hooks/useExploreState";
import { useDashboardStore } from "../../state/dashboardStore";
import { fetchDistrictSnapshots } from "../../services/regionApi";
import { runMonitoringRequest } from "../../services/monitoringQueue";
import "./dashboard-modules.css";

type Props = {
  explore?: ExploreState;
  detail?: DistrictDetail;
  alertsOnly?: boolean;
  series?: TimeSeriesPoint[];
  activeVariable?: string;
};

type TableRow = {
  districtId: string;
  districtName: string;
  provinceId?: string;
  provinceName?: string;
  tempMax?: number;
  tempMin?: number;
  ndvi?: number;
  vci?: number;
  spi3?: number;
};

type ProblemType = "drought" | "heat" | "veg" | "cold";
type ProblemStatus = "urgent" | "warning" | "normal";

const severityRank: Record<ProblemStatus, number> = {
  urgent: 3,
  warning: 2,
  normal: 1,
};

const toNumber = (value: unknown): number | undefined => {
  if (typeof value !== "number") return undefined;
  return Number.isFinite(value) ? value : undefined;
};

const droughtStatus = (spi3?: number): ProblemStatus => {
  if (spi3 === undefined) return "normal";
  if (spi3 <= -2.0) return "urgent";
  if (spi3 <= -1.0) return "warning";
  return "normal";
};

const vegetationStatus = (vci?: number, ndvi?: number): ProblemStatus => {
  if (typeof vci === "number") {
    if (vci <= 20) return "urgent";
    if (vci <= 35) return "warning";
    return "normal";
  }
  if (typeof ndvi === "number") {
    if (ndvi <= 0.2) return "urgent";
    if (ndvi <= 0.3) return "warning";
    return "normal";
  }
  return "normal";
};

const heatStatus = (tempMax?: number): ProblemStatus => {
  if (tempMax === undefined) return "normal";
  if (tempMax >= 40) return "urgent";
  if (tempMax >= 38) return "warning";
  return "normal";
};

const coldStatus = (tempMin?: number): ProblemStatus => {
  if (tempMin === undefined) return "normal";
  if (tempMin <= 5) return "urgent";
  if (tempMin <= 10) return "warning";
  return "normal";
};

const statusForType = (type: ProblemType, row: TableRow): ProblemStatus => {
  if (type === "drought") return droughtStatus(row.spi3);
  if (type === "heat") return heatStatus(row.tempMax);
  if (type === "veg") return vegetationStatus(row.vci, row.ndvi);
  return coldStatus(row.tempMin);
};

const labelForType = (type: ProblemType): string => {
  if (type === "drought") return "Drought";
  if (type === "heat") return "Heat";
  if (type === "veg") return "Vegetation";
  return "Cold";
};

const metricLabelForType = (type: ProblemType): string => {
  if (type === "drought") return "SPI-3";
  if (type === "heat") return "Temp Max (°C)";
  if (type === "veg") return "VCI (%)";
  return "Temp Min (°C)";
};

const descriptionForType = (type: ProblemType): string => {
  if (type === "drought") return "SPI-3 ≤ -1.0 (watch), ≤ -2.0 (urgent)";
  if (type === "heat") return "Temp Max ≥ 38°C (warning), ≥ 40°C (urgent)";
  if (type === "veg") return "VCI ≤ 35% (warning), ≤ 20% (urgent)";
  return "Temp Min ≤ 10°C (warning), ≤ 5°C (urgent)";
};

type SnapshotField = "tempMax" | "tempMin" | "ndvi" | "vci" | "spi3";

const MONITORING_SNAPSHOTS: { id: string; label: string; field: SnapshotField }[] = [
  { id: "temp_max", label: "heat", field: "tempMax" },
  { id: "temp_min", label: "cold nights", field: "tempMin" },
  { id: "ndvi", label: "NDVI", field: "ndvi" },
  { id: "vci", label: "vegetation condition", field: "vci" },
  { id: "spi3", label: "drought", field: "spi3" },
];

const typeIsLoaded = (type: ProblemType, received: ReadonlySet<string>) => {
  if (type === "drought") return received.has("spi3");
  if (type === "heat") return received.has("temp_max");
  if (type === "veg") return received.has("vci") || received.has("ndvi");
  return received.has("temp_min");
};

const formatStatus = (value?: number, thresholds?: [number, number]) => {
  if (value === undefined || !thresholds) return "n/a";
  if (value >= thresholds[1]) return "High";
  if (value >= thresholds[0]) return "Elevated";
  return "Normal";
};

type CardConfig = {
  id: string;
  label: string;
  value?: number;
  thresholds?: [number, number];
  unit: string;
  avg?: number;
  change?: number;
};

const summarizeSeries = (series?: TimeSeriesPoint[]) => {
  if (!series?.length) return undefined;
  const latest = series[series.length - 1].value;
  const recentWindow = series.slice(-7);
  const avg =
    recentWindow.reduce((acc, point) => acc + point.value, 0) /
    recentWindow.length;
  const prevWindow = series.slice(-14, -7);
  const prevAvg =
    prevWindow.length > 0
      ? prevWindow.reduce((acc, point) => acc + point.value, 0) /
        prevWindow.length
      : undefined;
  const change = prevAvg !== undefined ? avg - prevAvg : undefined;
  return { latest, avg, change };
};

export const MonitoringMatrix = ({
  explore: exploreFromParent,
  detail,
  alertsOnly,
  series,
  activeVariable,
}: Props) => {
  const localExplore = useExploreState({ enabled: !exploreFromParent });
  const explore = exploreFromParent ?? localExplore;
  const { selectedRegion, activeProvinceId, setSelectedRegion, setAlertsOnly } = useDashboardStore((state) => ({
    selectedRegion: state.selectedRegion,
    activeProvinceId: state.activeProvinceId,
    setSelectedRegion: state.setSelectedRegion,
    setAlertsOnly: state.setAlertsOnly,
  }));
  const latestValues = detail?.latest_values ?? [];
  const snapshotMap = new Map(
    latestValues.map((item) => [item.variable_id, item.value]),
  );

  const unitByVariable: Record<string, string> = {
    temp_mean: "°C",
    temp_min: "°C",
    temp_max: "°C",
    precipitation: "mm",
    ndvi: "index",
    vci: "%",
    spi3: "index",
    spi6: "index",
    spi12: "index",
    spei6: "index",
  };

  const cards: CardConfig[] = [
    {
      id: "heat",
      label: "Heat Wave Risk",
      value: snapshotMap.get("temp_max"),
      thresholds: [38, 40] as [number, number],
      unit: "°C",
    },
    {
      id: "cool",
      label: "Cool Nights",
      value: snapshotMap.get("temp_min"),
      thresholds: [10, 15] as [number, number],
      unit: "°C",
    },
    {
      id: "rainfall",
      label: "Rainfall",
      value: snapshotMap.get("precipitation"),
      thresholds: [5, 20] as [number, number],
      unit: "mm",
    },
    {
      id: "vci",
      label: "Vegetation Condition (VCI)",
      value: snapshotMap.get("vci"),
      unit: "%",
    },
  ].filter((card) => {
    if (!alertsOnly) return true;
    if (card.value === undefined || !card.thresholds) return false;
    return card.value >= card.thresholds[1];
  });

  const activeStats = summarizeSeries(series);
  if (activeStats) {
    cards.unshift({
      id: "active",
      label: `Active trend (${activeVariable ?? "variable"})`,
      value: activeStats.latest,
      unit: activeVariable ? unitByVariable[activeVariable] ?? "" : "",
      avg: activeStats.avg,
      change: activeStats.change,
    });
  }

  const [allTableRows, setAllTableRows] = useState<TableRow[]>([]);
  const [tableLoading, setTableLoading] = useState(true);
  const [tableError, setTableError] = useState<string>();
  const [tableWarning, setTableWarning] = useState<string>();
  const [loadingVariable, setLoadingVariable] = useState<string>();
  const [receivedVars, setReceivedVars] = useState<string[]>([]);
  const [snapshotsComplete, setSnapshotsComplete] = useState(false);
  const [tableReloadKey, setTableReloadKey] = useState(0);
  const [activeType, setActiveType] = useState<ProblemType>("drought");
  const [showAllDistricts, setShowAllDistricts] = useState(false);
  const [snapshotDateByVar, setSnapshotDateByVar] = useState<Record<string, string>>({});
  const pickedTypeRef = useRef(false);

  const provinceNameById = useMemo(() => {
    const entries = explore.options?.provinces?.map((p) => [p.province_id, p.province_name] as const) ?? [];
    return new Map(entries);
  }, [explore.options?.provinces]);

  const districtMap = useMemo(() => {
    const entries =
      (explore.options?.districts?.map((district) => [
        String(district.district_id),
        district,
      ] as const) ?? []) as Array<readonly [string, DistrictOption]>;
    return new Map<string, DistrictOption>(entries);
  }, [explore.options?.districts]);

  useEffect(() => {
    let cancelled = false;
    if (selectedRegion?.level === "district") return;
    const districts = explore.options?.districts;
    if (!districts) {
      if (explore.error) {
        setTableError("Failed to load district options for monitoring.");
        setTableLoading(false);
        setLoadingVariable(undefined);
      } else {
        setTableLoading(true);
        setLoadingVariable(undefined);
      }
      return;
    }

    setTableLoading(true);
    setTableError(undefined);
    setTableWarning(undefined);
    setSnapshotsComplete(false);
    setReceivedVars([]);
    setAllTableRows([]);
    setLoadingVariable(MONITORING_SNAPSHOTS[0]?.label);
    pickedTypeRef.current = false;

    let rows: TableRow[] = districts.map((district) => ({
      districtId: String(district.district_id),
      districtName: district.district_name,
      provinceId: district.province_id,
      provinceName: provinceNameById.get(district.province_id) ?? "—",
    }));

    const loadSnapshots = async () => {
      const failures: string[] = [];
      let displayed = false;

      for (const variable of MONITORING_SNAPSHOTS) {
        if (cancelled) return;
        setLoadingVariable(variable.label);
        try {
          const response = await runMonitoringRequest(() => fetchDistrictSnapshots(variable.id));
          if (cancelled) return;
          const values = new Map<string, number>();
          for (const snapshot of response.snapshots ?? []) {
            const value = toNumber(snapshot.value);
            if (value === undefined) continue;
            values.set(String(snapshot.district_id), value);
          }
          rows = rows.map((row) => ({
            ...row,
            [variable.field]: values.get(row.districtId),
          }));
          setAllTableRows(rows);
          setReceivedVars((current) =>
            current.includes(variable.id) ? current : [...current, variable.id],
          );
          setSnapshotDateByVar((current) => ({
            ...current,
            [response.variable_id]:
              response.resolved_date ?? response.requested_date ?? response.latest_date ?? "",
          }));
          setTableLoading(false);
          if (!displayed) {
            if (variable.id === "temp_max") setActiveType("heat");
            else if (variable.id === "temp_min") setActiveType("cold");
            else if (variable.id === "ndvi" || variable.id === "vci") setActiveType("veg");
            else setActiveType("drought");
          }
          displayed = true;
        } catch (error) {
          console.error(error);
          if (!cancelled) failures.push(variable.label);
        }
      }

      if (cancelled) return;
      setLoadingVariable(undefined);
      setSnapshotsComplete(true);
      setTableLoading(false);
      if (!displayed) {
        setTableError("Failed to load monitoring table.");
      } else if (failures.length > 0) {
        setTableWarning(`Could not load ${failures.join(", ")}.`);
      }
    };

    void loadSnapshots();
    return () => {
      cancelled = true;
    };
  }, [
    explore.options?.districts,
    explore.error,
    selectedRegion?.level,
    provinceNameById,
    tableReloadKey,
  ]);

  const types: ProblemType[] = ["drought", "heat", "veg", "cold"];

  const scopedRows = useMemo(() => {
    if (!activeProvinceId) return allTableRows;
    return allTableRows.filter((row) => row.provinceId === activeProvinceId);
  }, [activeProvinceId, allTableRows]);

  const received = useMemo(() => new Set(receivedVars), [receivedVars]);

  const countsByType = useMemo(() => {
    const out: Record<ProblemType, number> = {
      drought: 0,
      heat: 0,
      veg: 0,
      cold: 0,
    };
    for (const row of scopedRows) {
      for (const t of types) {
        if (!typeIsLoaded(t, received)) continue;
        if (statusForType(t, row) !== "normal") out[t] += 1;
      }
    }
    return out;
  }, [received, scopedRows]);

  const needsAttentionCount = useMemo(() => {
    return scopedRows.filter((row) =>
      types.some((type) => typeIsLoaded(type, received) && statusForType(type, row) !== "normal"),
    ).length;
  }, [received, scopedRows]);

  const totalDistricts = scopedRows.length;
  const normalDistricts = Math.max(0, totalDistricts - needsAttentionCount);

  useEffect(() => {
    if (!snapshotsComplete || pickedTypeRef.current || !scopedRows.length) return;
    pickedTypeRef.current = true;
    const best = [...types].sort((a, b) => (countsByType[b] ?? 0) - (countsByType[a] ?? 0))[0];
    if (best && (countsByType[best] ?? 0) > 0) {
      setActiveType(best);
    }
  }, [countsByType, scopedRows.length, snapshotsComplete]);

  const asOfVar =
    activeType === "drought"
      ? "spi3"
      : activeType === "heat"
        ? "temp_max"
        : activeType === "veg"
          ? "vci"
          : "temp_min";
  const asOfDate = snapshotDateByVar[asOfVar] || snapshotDateByVar.spi3 || "";

  const typeAlerts = useMemo(() => {
    const list = scopedRows
      .map((r) => ({ row: r, status: statusForType(activeType, r) }))
      .filter((x) => (showAllDistricts ? true : x.status !== "normal"));

    const metric = (r: TableRow): number => {
      if (activeType === "drought") return r.spi3 ?? 0;
      if (activeType === "heat") return r.tempMax ?? 0;
      if (activeType === "veg") return r.vci ?? (r.ndvi ?? 0);
      return r.tempMin ?? 0;
    };

    const metricSort = (a: number, b: number) => {
      if (activeType === "drought") return a - b; // more negative first
      if (activeType === "heat") return b - a; // higher first
      if (activeType === "veg") return a - b; // lower first
      return a - b; // colder first
    };

    return list.sort((a, b) => {
      const sd = severityRank[b.status] - severityRank[a.status];
      if (sd !== 0) return sd;
      return metricSort(metric(a.row), metric(b.row));
    });
  }, [activeType, scopedRows, showAllDistricts]);

  const badgeClass = (status: ProblemStatus) => {
    if (status === "urgent") {
      return "bg-rose-50 text-rose-800 ring-1 ring-rose-200 dark:bg-rose-500/10 dark:text-rose-200 dark:ring-rose-500/20";
    }
    if (status === "warning") {
      return "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/20";
    }
    return "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-500/20";
  };

  const statusLabel = (status: ProblemStatus) =>
    status === "urgent" ? "URGENT" : status === "warning" ? "WARNING" : "NORMAL";

  const activeTypeLoaded = typeIsLoaded(activeType, received);

  const metricValue = (row: TableRow): string => {
    if (!activeTypeLoaded) return "…";
    if (activeType === "drought") return row.spi3 !== undefined ? row.spi3.toFixed(2) : "—";
    if (activeType === "heat") return row.tempMax !== undefined ? row.tempMax.toFixed(1) : "—";
    if (activeType === "veg") return row.vci !== undefined ? `${row.vci.toFixed(0)}%` : row.ndvi !== undefined ? row.ndvi.toFixed(2) : "—";
    return row.tempMin !== undefined ? row.tempMin.toFixed(1) : "—";
  };

  if (selectedRegion?.level !== "district") {
    return (
      <section className="module-card monitoring-overview">
        <header className="monitoring-overview__header flex items-start justify-between gap-4 mb-6">
          <div className="flex-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-slate-400 mb-1">
              Climate monitoring dashboard
            </p>
            <h3 className="text-2xl font-extrabold text-gray-900 dark:text-white">Active issues</h3>
          </div>
          <div className="monitoring-overview__updated text-right flex-shrink-0">
            <p className="text-xs font-semibold text-gray-700 dark:text-slate-200 mb-1">Updated</p>
            <p className="text-sm font-medium text-gray-500 dark:text-slate-400">{asOfDate || "—"}</p>
          </div>
        </header>

        {tableLoading && allTableRows.length === 0 ? (
          <p className="mt-4 text-sm text-gray-600 dark:text-slate-300">
            {loadingVariable ? `Loading ${loadingVariable}…` : "Loading districts…"}
          </p>
        ) : tableError && allTableRows.length === 0 ? (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <p className="text-sm text-rose-700 dark:text-rose-300">{tableError}</p>
            <button
              type="button"
              onClick={() => {
                setTableError(undefined);
                setTableReloadKey((key) => key + 1);
                if (!explore.options?.districts) void explore.loadOptions();
              }}
              className="h-9 rounded-xl border border-rose-200 bg-white px-3 text-sm font-semibold text-rose-800 hover:bg-rose-50 dark:border-rose-500/30 dark:bg-slate-950 dark:text-rose-200 dark:hover:bg-rose-500/10"
            >
              Retry
            </button>
          </div>
        ) : snapshotsComplete && needsAttentionCount === 0 && !showAllDistricts ? (
          <div className="mt-4 rounded-2xl border border-dashed border-emerald-200 bg-emerald-50/40 p-10 text-center dark:border-emerald-500/20 dark:bg-emerald-500/10">
            <p className="text-xl font-extrabold text-emerald-900 dark:text-emerald-100">ALL CLEAR</p>
            <p className="mt-2 text-sm font-medium text-emerald-900/80 dark:text-emerald-100/80">
              No districts require attention.
            </p>
            <p className="mt-1 text-sm text-emerald-900/70 dark:text-emerald-100/70">
              {totalDistricts}/{totalDistricts} districts showing normal conditions across all indicators.
            </p>
            <button
              type="button"
              onClick={() => setShowAllDistricts(true)}
              className="mt-6 h-10 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              View all districts anyway →
            </button>
          </div>
        ) : (
          <>
            {loadingVariable && (
              <p className="mt-4 text-sm text-gray-600 dark:text-slate-300">
                Loading {loadingVariable}…
              </p>
            )}
            {tableWarning && (
              <p className="mt-2 text-sm text-amber-800 dark:text-amber-200">{tableWarning}</p>
            )}
            <div className="mt-4 rounded-2xl border border-gray-200/70 bg-white/60 p-4 dark:border-slate-800/70 dark:bg-slate-950/30">
              <p className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-slate-400 mb-3">
                Current status
              </p>
              <div className="monitoring-summary-grid grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-gray-200/70 bg-white/60 p-4 dark:border-slate-800/70 dark:bg-slate-950/25">
                  <p className="text-3xl font-extrabold tabular-nums text-gray-900 dark:text-white mb-2">{needsAttentionCount}</p>
                  <p className="text-xs font-semibold text-gray-600 dark:text-slate-300 leading-tight">districts need<br />attention</p>
                </div>
                <div className="rounded-xl border border-gray-200/70 bg-white/60 p-4 dark:border-slate-800/70 dark:bg-slate-950/25">
                  <p className="text-3xl font-extrabold tabular-nums text-gray-900 dark:text-white mb-2">{normalDistricts}</p>
                  <p className="text-xs font-semibold text-gray-600 dark:text-slate-300 leading-tight">districts<br />normal</p>
                </div>
                <div className="rounded-xl border border-gray-200/70 bg-white/60 p-4 dark:border-slate-800/70 dark:bg-slate-950/25">
                  <p className="text-3xl font-extrabold tabular-nums text-gray-900 dark:text-white mb-2">{totalDistricts}</p>
                  <p className="text-xs font-semibold text-gray-600 dark:text-slate-300 leading-tight">total districts<br />monitored</p>
                </div>
              </div>
            </div>

            <div className="mt-4 rounded-2xl border border-gray-200/70 bg-white/50 p-4 dark:border-slate-800/70 dark:bg-slate-950/20">
              <p className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-slate-400">
                Filter by problem type
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {types.map((t) => {
                  const count = countsByType[t] ?? 0;
                  const active = t === activeType;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setActiveType(t);
                        setShowAllDistricts(false);
                        setAlertsOnly(true);
                      }}
                      className={[
                        "monitoring-type-filter h-9 rounded-xl border px-3 text-sm font-semibold transition-colors",
                        active
                          ? "border-primary-600 bg-primary-600 text-white"
                          : "border-gray-200 bg-white text-gray-800 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-900",
                      ].join(" ")}
                    >
                      {labelForType(t)}{" "}
                      <span className={active ? "text-white/80" : "text-gray-500 dark:text-slate-400"}>
                        ({count})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 rounded-2xl border border-gray-200/70 bg-white/50 p-4 dark:border-slate-800/70 dark:bg-slate-950/20">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-slate-400">
                    Districts with {labelForType(activeType).toLowerCase()} conditions ({countsByType[activeType] ?? 0})
                  </p>
                  <p className="mt-1 text-[11px] font-medium text-gray-500 dark:text-slate-400">
                    {descriptionForType(activeType)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {!showAllDistricts ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowAllDistricts(true);
                        setAlertsOnly(false);
                      }}
                      className="h-9 rounded-xl border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-800 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-900"
                    >
                      View all districts →
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setShowAllDistricts(false);
                        setAlertsOnly(true);
                      }}
                      className="h-9 rounded-xl border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-800 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-900"
                    >
                      Hide normal districts ←
                    </button>
                  )}
                </div>
              </div>

              {!activeTypeLoaded ? (
                <p className="mt-4 text-sm text-gray-600 dark:text-slate-300">
                  Loading {labelForType(activeType).toLowerCase()}…
                </p>
              ) : !showAllDistricts && (countsByType[activeType] ?? 0) === 0 ? (
                <div className="mt-4 rounded-2xl border border-dashed border-gray-200 bg-white/60 p-8 text-center dark:border-slate-800 dark:bg-slate-950/25">
                  <p className="text-lg font-semibold text-gray-900 dark:text-white">No alerts for this type</p>
                  <p className="mt-1 text-sm text-gray-600 dark:text-slate-300">
                    All districts are normal for {labelForType(activeType).toLowerCase()} conditions.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAllDistricts(true);
                      setAlertsOnly(false);
                    }}
                    className="mt-5 h-9 rounded-lg bg-gray-100 px-4 text-sm font-semibold text-gray-800 hover:bg-gray-200 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                  >
                    View all districts anyway →
                  </button>
                </div>
              ) : (
                <div className="mt-4 overflow-hidden rounded-2xl border border-gray-200/70 dark:border-slate-800/70">
                  <div className="monitoring-table__header grid grid-cols-4 gap-0 bg-gray-50 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:bg-slate-900/40 dark:text-slate-400">
                    <span className="truncate">District</span>
                    <span className="truncate">Province</span>
                    <span className="text-right">{metricLabelForType(activeType)}</span>
                    <span className="text-right">Status</span>
                  </div>
                  <div className="divide-y divide-gray-200/70 dark:divide-slate-800/70">
                    {typeAlerts.map(({ row, status }) => (
                      <button
                        key={row.districtId}
                        type="button"
                        onClick={() =>
                          setSelectedRegion({
                            level: "district",
                            code: row.districtId,
                            name: row.districtName,
                            data_id: districtMap.get(row.districtId)?.data_id ?? undefined,
                          })
                        }
                        className="monitoring-table__row grid w-full grid-cols-4 items-center gap-0 px-3 py-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-slate-900/40"
                      >
                        <span className="truncate font-semibold text-gray-900 dark:text-white">{row.districtName}</span>
                        <span className="truncate text-[13px] text-gray-600 dark:text-slate-300">{row.provinceName ?? "—"}</span>
                        <span className="text-right tabular-nums text-[13px] text-gray-800 dark:text-slate-100">
                          {metricValue(row)}
                        </span>
                        <span className="text-right">
                          {activeTypeLoaded ? (
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${badgeClass(status)}`}>
                              {statusLabel(status)}
                            </span>
                          ) : (
                            <span className="text-[13px] text-gray-400 dark:text-slate-500">…</span>
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    );
  }

  if (cards.length === 0) {
    return (
      <section className="module-card">
        <header className="module-card__header">
          <h3>Monitoring</h3>
          <p>No alerts for current filters.</p>
        </header>
      </section>
    );
  }

  return (
    <section className="module-card">
      <header className="module-card__header">
        <h3>Monitoring</h3>
        <p>Live indicators derived from latest snapshots.</p>
      </header>
      <div className="monitoring-matrix">
        {cards.map((card) => (
          <article key={card.id} className="monitoring-card">
            <p className="pulse-card__label">{card.label}</p>
            <p className="pulse-card__value">
              {typeof card.value === "number"
                ? `${card.value.toFixed(1)} ${card.unit}`.trim()
                : "--"}
            </p>
            {card.avg !== undefined && (
              <p className="pulse-card__label">
                7d avg: {card.avg.toFixed(2)} {card.unit}
              </p>
            )}
            {card.change !== undefined && (
              <p
                className={`monitoring-card__delta ${
                  card.change >= 0
                    ? "monitoring-card__delta--positive"
                    : "monitoring-card__delta--negative"
                }`}
              >
                Δ7d {card.change >= 0 ? "+" : ""}
                {card.change.toFixed(2)}
              </p>
            )}
            {!card.change && (
              <p className="pulse-card__label">
                Status: {formatStatus(card.value, card.thresholds)}
              </p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
};

