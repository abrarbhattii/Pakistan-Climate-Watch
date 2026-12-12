import { useMemo, useState } from "react";
import { DashboardShell } from "../../layout/DashboardShell";
import { useExploreState } from "../../hooks/useExploreState";
import { useDataFreshness } from "../../hooks/useDataFreshness";
import { apiConfig } from "../../config/apiConfig";
import { fetchTimeSeries } from "../../services/exploreApi";
import type { TimeSeriesPoint } from "../../types/timeseries";
import {
  fetchDistrictGeoJSON,
  fetchDistrictSnapshots,
} from "../../services/regionApi";
import "./DataDocsPage.css";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "datasets", label: "Datasets" },
  { id: "api", label: "API" },
  { id: "downloads", label: "Downloads" },
  { id: "faq", label: "FAQ" },
];

const DATASET_CARDS = [
  {
    id: "temperature",
    icon: "🌡️",
    title: "Temperature (ERA5-Land)",
    source: "ECMWF ERA5-Land Reanalysis",
    resolution: "0.1° (~11 km) | Daily",
    coverage: "1981–present (as configured)",
    update: "Daily (24h lag)",
    sampleVariableId: "temp_mean",
    variables: [
      "temp_mean – daily mean temperature (°C)",
      "temp_max – daily maximum temperature (°C)",
      "temp_min – daily minimum temperature (°C)",
    ],
    processing: [
      "District-level aggregation via zonal mean",
      "Quality control to remove missing pixels",
    ],
    citation: "Hersbach et al. (2020). ERA5-Land reanalysis.",
  },
  {
    id: "rainfall",
    icon: "💧",
    title: "Rainfall (CHIRPS)",
    source: "CHIRPS v2.0",
    resolution: "0.05° (~5 km) | Daily",
    coverage: "1981–present (as configured)",
    update: "Daily (48h lag)",
    sampleVariableId: "precipitation",
    variables: [
      "precipitation – daily rainfall (mm)",
    ],
    processing: [
      "District totals via zonal sum",
    ],
    citation: "Funk et al. (2015). CHIRPS dataset.",
  },
  {
    id: "ndvi",
    icon: "🌱",
    title: "Vegetation (MODIS NDVI/VCI)",
    source: "MODIS (Terra/Aqua)",
    resolution: "250m | 16-day",
    coverage: "2000–present (as configured)",
    update: "Every 16 days",
    sampleVariableId: "ndvi",
    variables: [
      "ndvi – normalized difference vegetation index",
      "vci – vegetation condition index",
    ],
    processing: [
      "District-level aggregation via zonal mean",
      "Quality masking for clouds",
    ],
    citation: "Didan (2021). MODIS NDVI products.",
  },
  {
    id: "spi",
    icon: "🌵",
    title: "Drought Indices (SPI/SPEI)",
    source: "Derived from precipitation & ET",
    resolution: "Monthly",
    coverage: "1981–present (as configured)",
    update: "Monthly (within 5 days of month end)",
    sampleVariableId: "spi3",
    variables: [
      "spi3 / spi6 / spi12 – Standardized Precip Index",
      "spei6 – Standardized Precip Evap Index",
    ],
    processing: [
      "Computed from district aggregates",
      "Standardized over historical baseline",
    ],
    citation: "McKee et al. (1993). SPI methodology.",
  },
];

const statusLabel = (days?: number) => {
  if (days === undefined) return "Unknown";
  if (days <= 7) return "Fresh";
  if (days <= 45) return "Stale";
  return "Outdated";
};

const statusClass = (days?: number) => {
  if (days === undefined) return "freshness-chip";
  if (days <= 7) return "freshness-chip freshness-chip--fresh";
  if (days <= 45) return "freshness-chip freshness-chip--warn";
  return "freshness-chip freshness-chip--stale";
};

const resolveDaysSince = (latestDate?: string, fallback?: number) => {
  if (!latestDate) return fallback;
  const parsed = new Date(latestDate);
  if (Number.isNaN(parsed.getTime())) return fallback;
  const now = new Date();
  const diffMs = now.getTime() - parsed.getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24));
};

export const DataDocsPage = () => {
  const [activeTab, setActiveTab] = useState("overview");
  const [sampleOpen, setSampleOpen] = useState(false);
  const [sampleTitle, setSampleTitle] = useState("");
  const [sampleRows, setSampleRows] = useState<TimeSeriesPoint[]>([]);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleError, setSampleError] = useState<string>();
  const [downloadLoading, setDownloadLoading] = useState<string>();
  const [selectedDatasetId, setSelectedDatasetId] = useState<string | null>(null);
  const explore = useExploreState();
  const freshness = useDataFreshness();

  const sampleDistrict = explore.options?.districts?.[0];
  const districtId = sampleDistrict?.district_id ?? "<district_id>";
  const districtLabel = sampleDistrict?.district_name ?? "Select a district";

  const variableCount = explore.options?.variables?.length ?? 0;
  const indexCount = explore.options?.indices?.length ?? 0;

  const datasets = useMemo(() => {
    return freshness.datasets ?? [];
  }, [freshness.datasets]);

  const buildCurlSnippet = (variableId: string) => {
    const body = JSON.stringify({
      district_id: districtId,
      variable_id: variableId,
    });
    return [
      "curl -X POST http://localhost:8000/api/explore/timeseries",
      "-H \"Content-Type: application/json\"",
      `-d '${body}'`,
    ].join(" \\\n  ");
  };

  const copySnippet = async (variableId: string) => {
    try {
      await navigator.clipboard.writeText(buildCurlSnippet(variableId));
      alert("API snippet copied to clipboard"); // eslint-disable-line no-alert
    } catch (error) {
      console.error(error);
    }
  };

  const downloadFile = (contents: string, filename: string, type: string) => {
    const blob = new Blob([contents], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadGeoJSON = async () => {
    setDownloadLoading("boundaries");
    try {
      const geojson = await fetchDistrictGeoJSON();
      downloadFile(JSON.stringify(geojson, null, 2), "district_boundaries.geojson", "application/json");
    } catch (error) {
      console.error(error);
      alert("Failed to download boundaries."); // eslint-disable-line no-alert
    } finally {
      setDownloadLoading(undefined);
    }
  };

  const downloadSnapshot = async (label: string, variableId: string, format: "csv" | "json") => {
    setDownloadLoading(`${variableId}-${format}`);
    try {
      const response = await fetchDistrictSnapshots(variableId);
      const nameById = new Map(
        explore.options?.districts?.map((d) => [d.district_id, d.district_name]) ?? [],
      );
      const rows = response.snapshots.map((row) => ({
        district_id: row.district_id,
        district_name: nameById.get(row.district_id) ?? "",
        date: row.date ?? response.resolved_date ?? response.latest_date ?? "",
        value: row.value ?? "",
      }));
      if (format === "json") {
        downloadFile(JSON.stringify(rows, null, 2), `${label}_latest.json`, "application/json");
        return;
      }
      const header = "district_id,district_name,date,value";
      const csv = [
        header,
        ...rows.map((row) =>
          [
            row.district_id,
            `"${String(row.district_name).replace(/"/g, '""')}"`,
            row.date,
            row.value,
          ].join(","),
        ),
      ].join("\n");
      downloadFile(csv, `${label}_latest.csv`, "text/csv");
    } catch (error) {
      console.error(error);
      alert("Failed to download snapshot."); // eslint-disable-line no-alert
    } finally {
      setDownloadLoading(undefined);
    }
  };

  const openApiResponse = async (variableId: string) => {
    if (!districtId || districtId === "<district_id>") {
      alert("No district available yet."); // eslint-disable-line no-alert
      return;
    }
    try {
      const points = await fetchTimeSeries({
        district_id: districtId,
        variable_id: variableId,
      });
      const blob = new Blob([JSON.stringify(points, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error(error);
      alert("Failed to load API response."); // eslint-disable-line no-alert
    }
  };

  const openSampleData = async (title: string, variableId: string) => {
    if (!districtId || districtId === "<district_id>") {
      alert("No district available yet."); // eslint-disable-line no-alert
      return;
    }
    setSampleTitle(title);
    setSampleLoading(true);
    setSampleError(undefined);
    setSampleRows([]);
    setSampleOpen(true);
    try {
      const points = await fetchTimeSeries({
        district_id: districtId,
        variable_id: variableId,
      });
      setSampleRows(points.slice(-10));
    } catch (error) {
      console.error(error);
      setSampleError("Failed to load sample data.");
    } finally {
      setSampleLoading(false);
    }
  };

  const apiBaseUrl = apiConfig.baseURL;
  const examplePayload = {
    district_id: districtId,
    variable_id: "spi3",
    start_date: "2024-01-01",
    end_date: "2024-12-31",
  };
  const exampleCurl = [
    `curl -X POST ${apiBaseUrl}/explore/timeseries`,
    "-H \"Content-Type: application/json\"",
    `-d '${JSON.stringify(examplePayload)}'`,
  ].join(" \\\n  ");
  const examplePython = `import requests\n\nresponse = requests.post(\n  "${apiBaseUrl}/explore/timeseries",\n  json=${JSON.stringify(examplePayload, null, 2)}\n)\nprint(response.json())`;
  const exampleJs = `const response = await fetch("${apiBaseUrl}/explore/timeseries", {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify(${JSON.stringify(examplePayload, null, 2)}),\n});\nconst data = await response.json();\nconsole.log(data);`;
  const selectedDataset = DATASET_CARDS.find((dataset) => dataset.id === selectedDatasetId);

  return (
    <DashboardShell pageTitle="Data">
      <section className="data-page">
        <header className="module-card data-page__hero">
          <div>
            <p className="module-card__eyebrow">Data catalog</p>
            <h2>Datasets, variables, and access</h2>
            <p className="module-card__meta">
              Browse available datasets and copy API requests for time-series downloads.
            </p>
          </div>
          <div className="data-page__hero-meta">
            <div>
              <p className="pulse-card__label">Variables</p>
              <p className="data-page__metric">{variableCount}</p>
            </div>
            <div>
              <p className="pulse-card__label">Indices</p>
              <p className="data-page__metric">{indexCount}</p>
            </div>
          </div>
        </header>

        <nav className="data-tabs" aria-label="Data page sections">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`data-tab ${activeTab === tab.id ? "data-tab--active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        {activeTab === "overview" && (
          <>
            <section className="module-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Overview</p>
                  <h3>Data summary</h3>
                  <p className="module-card__meta">
                    Coverage and sources across Pakistan.
                  </p>
                </div>
              </header>
              <div className="data-summary">
                <div className="data-summary__card">
                  <div className="data-summary__header">
                    <h4>Coverage</h4>
                    <span className="data-summary__chip">Pakistan</span>
                  </div>
                  <div className="data-summary__stats">
                    <div>
                      <p className="data-summary__label">Districts</p>
                      <p className="data-summary__value">
                        {explore.options?.districts?.length ?? 0}
                      </p>
                    </div>
                    <div>
                      <p className="data-summary__label">Variables</p>
                      <p className="data-summary__value">{variableCount}</p>
                    </div>
                    <div>
                      <p className="data-summary__label">Indices</p>
                      <p className="data-summary__value">{indexCount}</p>
                    </div>
                  </div>
                  <p className="data-summary__note">
                    Time coverage varies by dataset and source.
                  </p>
                </div>
                <div className="data-summary__card">
                  <div className="data-summary__header">
                    <h4>Sources</h4>
                    <span className="data-summary__chip">Key datasets</span>
                  </div>
                  <ul className="data-summary__list">
                    {DATASET_CARDS.map((card) => (
                      <li key={card.id}>
                        <span>{card.icon}</span>
                        <span>{card.title}</span>
                        <span className="data-summary__muted">{card.source}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="data-summary__card">
                  <div className="data-summary__header">
                    <h4>Update frequency</h4>
                    <span className="data-summary__chip">Cadence</span>
                  </div>
                  <ul className="data-summary__list">
                    <li>
                      <span>🌡️</span>
                      <span>Temperature</span>
                      <span className="data-summary__muted">Daily</span>
                    </li>
                    <li>
                      <span>💧</span>
                      <span>Rainfall</span>
                      <span className="data-summary__muted">Daily</span>
                    </li>
                    <li>
                      <span>🌵</span>
                      <span>Indices</span>
                      <span className="data-summary__muted">Monthly</span>
                    </li>
                    <li>
                      <span>🌱</span>
                      <span>Vegetation</span>
                      <span className="data-summary__muted">16-day</span>
                    </li>
                  </ul>
                </div>
              </div>
            </section>

            <section className="module-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Availability</p>
                  <h3>Dataset freshness</h3>
                  <p className="module-card__meta">
                    {freshness.generatedAt
                      ? `Generated ${new Date(freshness.generatedAt).toLocaleString()}`
                      : "Latest ingestion status"}
                  </p>
                </div>
              </header>
              {freshness.loading ? (
                <p>Loading dataset metadata…</p>
              ) : freshness.error ? (
                <p>{freshness.error}</p>
              ) : datasets.length === 0 ? (
                <p>No dataset metadata found.</p>
              ) : (
                <div className="data-table__wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Dataset</th>
                        <th>Source</th>
                        <th>Frequency</th>
                        <th>Latest</th>
                        <th>Status</th>
                        <th>Rows</th>
                      </tr>
                    </thead>
                    <tbody>
                      {datasets.map((dataset) => (
                    <tr key={dataset.id}>
                      {(() => {
                        const daysSince = resolveDaysSince(
                          dataset.latest_date,
                          dataset.days_since_update,
                        );
                        return (
                          <>
                          <td>{dataset.title}</td>
                          <td>{dataset.source}</td>
                          <td>{dataset.frequency}</td>
                          <td>{dataset.latest_date ?? "No records"}</td>
                          <td>
                                <span className={statusClass(daysSince)}>
                                  {statusLabel(daysSince)}
                            </span>
                          </td>
                          <td>{dataset.row_count.toLocaleString()}</td>
                          </>
                        );
                      })()}
                    </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}

        {activeTab === "datasets" && (
          <>
            <section className="module-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Datasets</p>
                  <h3>Dataset catalog</h3>
                  <p className="module-card__meta">
                    Sources, coverage, and processing notes.
                  </p>
                </div>
              </header>
              <div className="dataset-grid">
                {DATASET_CARDS.map((dataset) => (
                  <button
                    key={dataset.id}
                    type="button"
                    className="dataset-tile"
                    onClick={() => setSelectedDatasetId(dataset.id)}
                  >
                    <div className="dataset-tile__icon">{dataset.icon}</div>
                    <h4>{dataset.title}</h4>
                    <p className="data-page__subtext">{dataset.source}</p>
                    <div className="dataset-tile__meta">
                      <span>{dataset.update}</span>
                      <span>{dataset.coverage}</span>
                    </div>
                    <div className="dataset-tile__count">
                      {dataset.variables.length} variables →
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <section className="module-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Variables</p>
                  <h3>API-ready variables</h3>
                  <p className="module-card__meta">
                    Example district: {districtLabel}
                  </p>
                </div>
              </header>
              {explore.loading && !explore.options ? (
                <p>Loading variables…</p>
              ) : explore.error ? (
                <p>{explore.error}</p>
              ) : (
                <div className="data-drawer__grid">
                  {explore.options?.variables?.map((variable) => (
                    <article key={variable.id} className="data-drawer__card">
                      <div>
                        <h4>{variable.name}</h4>
                        <p className="pulse-card__label">
                          {variable.source} • {variable.unit}
                        </p>
                        {variable.frequency?.length ? (
                          <p className="data-page__subtext">
                            Frequency: {variable.frequency.join(", ")}
                          </p>
                        ) : null}
                      </div>
                      <div className="data-drawer__actions">
                        <button
                          type="button"
                          className="button-primary"
                          onClick={() => openApiResponse(variable.id)}
                        >
                          Open API result
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="module-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Indices</p>
                  <h3>Climate indices</h3>
                  <p className="module-card__meta">
                    Derived drought and vegetation indices.
                  </p>
                </div>
              </header>
              {explore.loading && !explore.options ? (
                <p>Loading indices…</p>
              ) : explore.error ? (
                <p>{explore.error}</p>
              ) : (
                <div className="data-drawer__grid">
                  {explore.options?.indices?.map((index) => (
                    <article key={index.id} className="data-drawer__card">
                      <div>
                        <h4>{index.name}</h4>
                        <p className="pulse-card__label">
                          {index.description ?? "Climate index"}
                        </p>
                      </div>
                      <div className="data-drawer__actions">
                        <button
                          type="button"
                          className="button-secondary"
                          onClick={() => openApiResponse(index.id)}
                        >
                          Open API result
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            {selectedDataset && (
              <div className="dataset-panel">
                <div
                  className="dataset-panel__backdrop"
                  onClick={() => setSelectedDatasetId(null)}
                />
                <aside className="dataset-panel__content">
                  <header className="dataset-panel__header">
                    <div>
                      <p className="module-card__eyebrow">Dataset</p>
                      <h3>
                        {selectedDataset.icon} {selectedDataset.title}
                      </h3>
                      <p className="module-card__meta">{selectedDataset.source}</p>
                    </div>
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => setSelectedDatasetId(null)}
                    >
                      Close
                    </button>
                  </header>
                  <div className="dataset-panel__meta">
                    <span>{selectedDataset.resolution}</span>
                    <span>{selectedDataset.coverage}</span>
                    <span>{selectedDataset.update}</span>
                  </div>
                  <div className="dataset-panel__section">
                    <p className="dataset-section__title">Variables</p>
                    <ul>
                      {selectedDataset.variables.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="dataset-panel__section">
                    <p className="dataset-section__title">Processing</p>
                    <ul>
                      {selectedDataset.processing.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                    <p className="data-page__subtext">
                      Citation: {selectedDataset.citation}
                    </p>
                  </div>
                  <div className="dataset-panel__actions">
                    <button
                      type="button"
                      className="button-primary"
                      onClick={() =>
                        openSampleData(
                          selectedDataset.title,
                          selectedDataset.sampleVariableId,
                        )
                      }
                    >
                      View sample data
                    </button>
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => openApiResponse(selectedDataset.sampleVariableId)}
                    >
                      Open API result
                    </button>
                  </div>
                </aside>
              </div>
            )}
          </>
        )}

        {activeTab === "api" && (
          <>
            <section className="module-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">API reference</p>
                  <h3>Base URL</h3>
                  <p className="module-card__meta">{apiBaseUrl}</p>
                </div>
              </header>
              <div className="api-endpoints">
                <div className="api-endpoint">
                  <h4>GET /regions/districts/map</h4>
                  <p>Download district boundaries as GeoJSON.</p>
                </div>
                <div className="api-endpoint">
                  <h4>POST /explore/timeseries</h4>
                  <p>Time-series for one district and variable.</p>
                </div>
                <div className="api-endpoint">
                  <h4>GET /regions/snapshots/:variable_id</h4>
                  <p>Latest snapshot map for a variable.</p>
                </div>
              </div>
            </section>

            <section className="module-card">
              <header className="module-card__header">
                <div>
                  <p className="module-card__eyebrow">Examples</p>
                  <h3>Requests</h3>
                  <p className="module-card__meta">
                    Example district: {districtLabel}
                  </p>
                </div>
              </header>
              <div className="api-snippets">
                <div className="api-snippet">
                  <div className="api-snippet__header">
                    <h4>cURL</h4>
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => openApiResponse("spi3")}
                    >
                      Open API result
                    </button>
                  </div>
                  <pre>{exampleCurl}</pre>
                </div>
                <div className="api-snippet">
                  <div className="api-snippet__header">
                    <h4>Python</h4>
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => navigator.clipboard.writeText(examplePython)}
                    >
                      Copy code
                    </button>
                  </div>
                  <pre>{examplePython}</pre>
                </div>
                <div className="api-snippet">
                  <div className="api-snippet__header">
                    <h4>JavaScript</h4>
                    <button
                      type="button"
                      className="button-secondary"
                      onClick={() => navigator.clipboard.writeText(exampleJs)}
                    >
                      Copy code
                    </button>
                  </div>
                  <pre>{exampleJs}</pre>
                </div>
              </div>
            </section>
          </>
        )}

        {activeTab === "downloads" && (
          <section className="module-card">
            <header className="module-card__header">
              <div>
                <p className="module-card__eyebrow">Downloads</p>
                <h3>Bulk exports</h3>
                <p className="module-card__meta">
                  Download builders are in progress. Use the API for now.
                </p>
              </div>
            </header>
            <div className="downloads-grid">
              <article className="downloads-card">
                <h4>District boundaries (GeoJSON)</h4>
                <p className="data-page__subtext">145 districts • GeoJSON</p>
                <button
                  type="button"
                  className="button-secondary"
                  onClick={downloadGeoJSON}
                  disabled={downloadLoading === "boundaries"}
                >
                  {downloadLoading === "boundaries" ? "Preparing…" : "Download"}
                </button>
              </article>
              <article className="downloads-card">
                <h4>Temperature – latest snapshot</h4>
                <p className="data-page__subtext">Latest district values</p>
                <div className="downloads-card__actions">
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("temperature", "temp_mean", "csv")}
                    disabled={downloadLoading === "temp_mean-csv"}
                  >
                    {downloadLoading === "temp_mean-csv" ? "Preparing…" : "CSV"}
                  </button>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("temperature", "temp_mean", "json")}
                    disabled={downloadLoading === "temp_mean-json"}
                  >
                    {downloadLoading === "temp_mean-json" ? "Preparing…" : "JSON"}
                  </button>
                </div>
              </article>
              <article className="downloads-card">
                <h4>Rainfall – latest snapshot</h4>
                <p className="data-page__subtext">Latest district values</p>
                <div className="downloads-card__actions">
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("rainfall", "precipitation", "csv")}
                    disabled={downloadLoading === "precipitation-csv"}
                  >
                    {downloadLoading === "precipitation-csv" ? "Preparing…" : "CSV"}
                  </button>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("rainfall", "precipitation", "json")}
                    disabled={downloadLoading === "precipitation-json"}
                  >
                    {downloadLoading === "precipitation-json" ? "Preparing…" : "JSON"}
                  </button>
                </div>
              </article>
              <article className="downloads-card">
                <h4>Drought indices – SPI-3 snapshot</h4>
                <p className="data-page__subtext">Latest district values</p>
                <div className="downloads-card__actions">
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("spi3", "spi3", "csv")}
                    disabled={downloadLoading === "spi3-csv"}
                  >
                    {downloadLoading === "spi3-csv" ? "Preparing…" : "CSV"}
                  </button>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("spi3", "spi3", "json")}
                    disabled={downloadLoading === "spi3-json"}
                  >
                    {downloadLoading === "spi3-json" ? "Preparing…" : "JSON"}
                  </button>
                </div>
              </article>
              <article className="downloads-card">
                <h4>Vegetation – NDVI snapshot</h4>
                <p className="data-page__subtext">Latest district values</p>
                <div className="downloads-card__actions">
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("ndvi", "ndvi", "csv")}
                    disabled={downloadLoading === "ndvi-csv"}
                  >
                    {downloadLoading === "ndvi-csv" ? "Preparing…" : "CSV"}
                  </button>
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => downloadSnapshot("ndvi", "ndvi", "json")}
                    disabled={downloadLoading === "ndvi-json"}
                  >
                    {downloadLoading === "ndvi-json" ? "Preparing…" : "JSON"}
                  </button>
                </div>
              </article>
            </div>
          </section>
        )}

        {activeTab === "faq" && (
          <section className="module-card">
            <header className="module-card__header">
              <div>
                <p className="module-card__eyebrow">FAQ</p>
                <h3>Common questions</h3>
                <p className="module-card__meta">
                  Answers about coverage, updates, and usage.
                </p>
              </div>
            </header>
            <div className="faq-list">
              <details>
                <summary>Why do update dates differ by variable?</summary>
                <p>
                  Each source has its own latency. Reanalysis and rainfall
                  update daily, while vegetation products update on 16-day
                  cycles. Indices update monthly after inputs are available.
                </p>
              </details>
              <details>
                <summary>How are drought indices calculated?</summary>
                <p>
                  SPI/SPEI follow standard methodology and are computed from
                  district aggregates over a historical baseline.
                </p>
              </details>
              <details>
                <summary>Why is data missing for some districts?</summary>
                <p>
                  Causes include cloud cover, sensor gaps, and quality filtering.
                  We keep quality controls strict and surface gaps transparently.
                </p>
              </details>
              <details>
                <summary>Can I use this data commercially?</summary>
                <p>
                  Most source datasets are open. Derived district aggregates are
                  provided for research and planning with attribution.
                </p>
              </details>
              <details>
                <summary>How often are indices updated?</summary>
                <p>
                  Indices are updated monthly, typically within a few days after
                  month end.
                </p>
              </details>
            </div>
          </section>
        )}

        {sampleOpen && (
          <div className="sample-modal">
            <div className="sample-modal__backdrop" onClick={() => setSampleOpen(false)} />
            <div className="sample-modal__panel">
              <header className="sample-modal__header">
                <div>
                  <p className="module-card__eyebrow">Sample data</p>
                  <h3>{sampleTitle}</h3>
                  <p className="module-card__meta">
                    District: {districtLabel}
                  </p>
                </div>
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => setSampleOpen(false)}
                >
                  Close
                </button>
              </header>
              {sampleLoading ? (
                <p>Loading sample data…</p>
              ) : sampleError ? (
                <p>{sampleError}</p>
              ) : sampleRows.length === 0 ? (
                <p>No sample data available.</p>
              ) : (
                <div className="data-table__wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sampleRows.map((row) => (
                        <tr key={row.date}>
                          <td>{row.date}</td>
                          <td>{row.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </DashboardShell>
  );
};
