import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchExploreOptions,
  fetchTimeSeries,
} from "../services/exploreApi";
import { runMonitoringRequest } from "../services/monitoringQueue";
import type {
  ExploreOptions,
  TimeSeriesPoint,
  TimeSeriesRequest,
} from "../types/timeseries";

export type ExploreState = {
  options?: ExploreOptions;
  loading: boolean;
  error?: string;
  timeSeries: TimeSeriesPoint[];
  loadOptions: () => Promise<void>;
  loadTimeSeries: (payload: TimeSeriesRequest) => Promise<void>;
};

type UseExploreOptions = {
  enabled?: boolean;
  queued?: boolean;
};

export function useExploreState(config?: UseExploreOptions): ExploreState {
  const enabled = config?.enabled !== false;
  const queued = config?.queued === true;
  const [options, setOptions] = useState<ExploreOptions>();
  const [timeSeries, setTimeSeries] = useState<TimeSeriesPoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const mountedRef = useRef(true);
  const latestRequestRef = useRef(0);

  const loadOptions = useCallback(async () => {
    const requestId = ++latestRequestRef.current;
    setLoading(true);
    setError(undefined);
    try {
      const data = await (queued
        ? runMonitoringRequest(() => fetchExploreOptions())
        : fetchExploreOptions());
      const hasStatus = data.variables?.some((item) => Boolean(item.status));
      const normalized = hasStatus
        ? { ...data, variables: data.variables.filter((item) => item.status === "production") }
        : data;
      if (mountedRef.current && requestId === latestRequestRef.current) {
        setOptions(normalized);
      }
    } catch (err) {
      console.error(err);
      if (mountedRef.current && requestId === latestRequestRef.current) {
        setError("Failed to load explore options.");
      }
    } finally {
      if (mountedRef.current && requestId === latestRequestRef.current) {
        setLoading(false);
      }
    }
  }, [queued]);

  const loadTimeSeries = useCallback(async (payload: TimeSeriesRequest) => {
    const requestId = ++latestRequestRef.current;
    setLoading(true);
    setError(undefined);
    try {
      const data = await (queued
        ? runMonitoringRequest(() => fetchTimeSeries(payload))
        : fetchTimeSeries(payload));
      if (mountedRef.current && requestId === latestRequestRef.current) {
        setTimeSeries(data);
      }
    } catch (err: any) {
      console.error(err);
      if (mountedRef.current && requestId === latestRequestRef.current) {
        if (err?.response?.status === 404) {
          setTimeSeries([]);
          setError("No data available for this selection.");
        } else {
          setError("Failed to load time series.");
        }
      }
    } finally {
      if (mountedRef.current && requestId === latestRequestRef.current) {
        setLoading(false);
      }
    }
  }, [queued]);

  useEffect(() => {
    if (!enabled) return;
    mountedRef.current = true;
    loadOptions();
    return () => {
      mountedRef.current = false;
    };
  }, [enabled, loadOptions]);

  return { options, loading, error, timeSeries, loadOptions, loadTimeSeries };
}
