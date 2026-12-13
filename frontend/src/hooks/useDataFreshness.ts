import { useEffect, useState } from "react";
import type { DatasetFreshness } from "../types/metadata";
import { fetchFreshness } from "../services/metadataApi";
import { runMonitoringRequest } from "../services/monitoringQueue";

type FreshnessState = {
  datasets: DatasetFreshness[];
  generatedAt?: string;
  loading: boolean;
  error?: string;
};

export function useDataFreshness(options?: { queued?: boolean }): FreshnessState {
  const queued = options?.queued === true;
  const [datasets, setDatasets] = useState<DatasetFreshness[]>([]);
  const [generatedAt, setGeneratedAt] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;
    const pending = queued ? runMonitoringRequest(() => fetchFreshness()) : fetchFreshness();
    pending
      .then((response) => {
        if (!active) return;
        setDatasets(response.datasets);
        setGeneratedAt(response.generated_at);
        setError(undefined);
      })
      .catch((err) => {
        console.error(err);
        if (active) {
          setError("Failed to load data freshness.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [queued]);

  return { datasets, generatedAt, loading, error };
}

