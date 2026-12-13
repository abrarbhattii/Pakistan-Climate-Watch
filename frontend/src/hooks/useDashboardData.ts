import { useEffect, useMemo, useState } from "react";
import { subDays, formatISO } from "date-fns";
import type { AxiosError } from "axios";
import { fetchTimeSeries } from "../services/exploreApi";
import { fetchDistrictDetail } from "../services/regionApi";
import type { DistrictDetail } from "../types/regions";
import type { TimeSeriesPoint } from "../types/timeseries";
import { useDashboardStore } from "../state/dashboardStore";
import { runMonitoringRequest } from "../services/monitoringQueue";
import { useDataFreshness } from "./useDataFreshness";
import {
  DEFAULT_VARIABLE_BY_GROUP,
  DEFAULT_VARIABLE_FALLBACK,
} from "../constants/variables";

const toIsoDate = (value?: string | Date | null) => {
  if (!value) return undefined;
  if (typeof value === "string") return value;
  return formatISO(value, { representation: "date" });
};

export function useDashboardData(options?: { queued?: boolean }) {
  const queued = options?.queued === true;
  const { selectedRegion, variableGroups, timeRange } = useDashboardStore(
    (state) => ({
      selectedRegion: state.selectedRegion,
      variableGroups: state.variableGroups,
      timeRange: state.timeRange,
    }),
  );
  const freshness = useDataFreshness({ queued });

  const [detail, setDetail] = useState<DistrictDetail>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string>();

  const [series, setSeries] = useState<TimeSeriesPoint[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesError, setSeriesError] = useState<string>();

  const activeVariable = useMemo(() => {
    const primaryGroup = variableGroups[0];
    return DEFAULT_VARIABLE_BY_GROUP[primaryGroup] ?? DEFAULT_VARIABLE_FALLBACK;
  }, [variableGroups]);

  const datasetLatest = useMemo(() => {
    const datasetId =
      activeVariable === "precipitation"
        ? "rainfall"
        : activeVariable === "ndvi" || activeVariable === "vci"
          ? "ndvi"
          : activeVariable.startsWith("temp_")
            ? "temperature"
            : undefined;
    if (!datasetId) return undefined;
    return freshness.datasets.find((d) => d.id === datasetId)?.latest_date;
  }, [activeVariable, freshness.datasets]);

  const cappedTimeRange = useMemo(() => {
    // Keep UI selection, but cap the API "end" to the dataset latest date (if known).
    const requestedEnd = new Date(timeRange.end);
    const latest = datasetLatest ? new Date(datasetLatest) : undefined;
    if (!latest || Number.isNaN(latest.getTime())) {
      return timeRange;
    }
    const end = latest < requestedEnd ? datasetLatest : timeRange.end;
    if (!end) return timeRange;
    // If capping makes end < start (bad range), shift start to a safe window.
    const requestedStart = new Date(timeRange.start);
    const endDate = new Date(end);
    if (endDate < requestedStart) {
      const fallbackStart = formatISO(subDays(endDate, 30), { representation: "date" });
      return { ...timeRange, start: fallbackStart, end };
    }
    return { ...timeRange, end };
  }, [timeRange, datasetLatest]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedRegion || selectedRegion.level !== "district") {
      setDetail(undefined);
      setDetailError(undefined);
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    setDetailError(undefined);
    const detailRequest = () => fetchDistrictDetail(selectedRegion.code);
    const pendingDetail = queued ? runMonitoringRequest(detailRequest) : detailRequest();
    pendingDetail
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) setDetailError("Failed to load district details.");
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [queued, selectedRegion]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedRegion || selectedRegion.level !== "district") {
      setSeries([]);
      setSeriesError(undefined);
      setSeriesLoading(false);
      return;
    }
    setSeriesLoading(true);
    setSeriesError(undefined);
    const payload = {
      district_id: selectedRegion.code,
      data_id: selectedRegion.data_id,
      variable_id: activeVariable,
      start_date: toIsoDate(cappedTimeRange.start),
      end_date: toIsoDate(cappedTimeRange.end),
    };
    const seriesRequest = () => fetchTimeSeries(payload);
    const pendingSeries = queued ? runMonitoringRequest(seriesRequest) : seriesRequest();
    pendingSeries
      .then((points) => {
        if (!cancelled) setSeries(points);
      })
      .catch((err: AxiosError) => {
        console.error(err);
        if (cancelled) return;
        // 404: no data for range — surface cleanly
        if (err.response?.status === 404) {
          setSeries([]);
          setSeriesError("No data available for this range.");
          return;
        }
        // Fallback to last 30 days to provide some data
        const today = toIsoDate(payload.end_date) ?? formatISO(new Date(), { representation: "date" });
        const fallbackStart = formatISO(subDays(new Date(), 30), {
          representation: "date",
        });
        setSeriesError("Failed to load full time series. Showing fallback.");
        const fallbackRequest = () =>
          fetchTimeSeries({
            district_id: payload.district_id,
            data_id: payload.data_id,
            variable_id: payload.variable_id,
            start_date: fallbackStart,
            end_date: today,
          });
        const pendingFallback = queued
          ? runMonitoringRequest(fallbackRequest)
          : fallbackRequest();
        pendingFallback
          .then((points) => {
            if (!cancelled) setSeries(points);
          })
          .catch((error) => {
            console.error(error);
            if (!cancelled) setSeries([]);
          });
      })
      .finally(() => {
        if (!cancelled) setSeriesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [queued, selectedRegion, activeVariable, cappedTimeRange]);

  return {
    activeVariable,
    datasetLatest,
    cappedTimeRange,
    detail,
    detailLoading,
    detailError,
    series,
    seriesLoading,
    seriesError,
  };
}

