"""Services powering the Climate Control Center overview endpoints."""

from __future__ import annotations

from datetime import date as date_type, datetime, timedelta
from typing import Dict, List, Optional, Tuple

import pandas as pd

from app.schemas.overview import (  # pylint: disable=import-error
    AIBriefResponse,
    AlertBucket,
    AlertsSummaryResponse,
    BiggestChange,
    ChangeMetric,
    ChangesResponse,
    DistrictAlert,
    DistrictAlertsResponse,
)
from app.services import region_service, timeseries_service  # pylint: disable=import-error

ALERT_PRIORITY = {"critical": 0, "high": 1, "watch": 2, "normal": 3}

def _district_metadata() -> pd.DataFrame:
    df = region_service.list_districts()[  # type: ignore[call-arg]
        ["district_id", "district_name", "province_id", "province_name"]
    ].copy()
    df["district_id"] = df["district_id"].astype(str)
    return df

def _normalize_target_date(value: Optional[date_type]) -> Optional[date_type]:
    if value is None:
        return None
    if isinstance(value, pd.Timestamp):
        return value.date()
    return value

def _prepare_district_metrics(target_date: Optional[date_type] = None) -> pd.DataFrame:
    metrics = _district_metadata()

    def attach(variable_id: str, alias: str, date_override: Optional[date_type]):
        normalized = _normalize_target_date(date_override)
        snapshot = timeseries_service.get_snapshot_map(variable_id, normalized)
        if snapshot.empty:
            metrics[alias] = pd.NA
            return
        snapshot["district_id"] = snapshot["district_id"].astype(str)
        mapping = snapshot.set_index("district_id")["value"]
        metrics[alias] = metrics["district_id"].map(mapping)

    attach("temp_max", "temp_max", target_date)
    attach("precipitation", "precipitation", target_date)
    attach("vci", "vci", target_date)
    return metrics

def _to_float(value: object) -> Optional[float]:
    if value is None or pd.isna(value):
        return None
    return float(value)

def _classify_alert(row: pd.Series) -> Tuple[str, Optional[str], Optional[str]]:
    temp = _to_float(row.get("temp_max"))
    rainfall = _to_float(row.get("precipitation"))
    vci = _to_float(row.get("vci"))

    if temp is not None and temp >= 45:
        return "critical", "extreme_heat", f"Temp {temp:.1f}°C"
    if rainfall is not None and rainfall >= 80:
        return "critical", "flood_risk", f"Rain {rainfall:.1f} mm"
    if vci is not None and vci <= 25:
        return "critical", "drought", f"VCI {vci:.0f}"
    if rainfall is not None and rainfall >= 50:
        return "high", "flood_watch", f"Rain {rainfall:.1f} mm"
    if temp is not None and temp >= 40:
        return "high", "heat_wave", f"Temp {temp:.1f}°C"
    if vci is not None and vci <= 40:
        return "high", "vegetation_stress", f"VCI {vci:.0f}"
    if temp is not None and temp >= 37:
        return "watch", "elevated_temps", f"Temp {temp:.1f}°C"
    if vci is not None and vci <= 55:
        return "watch", "vegetation_watch", f"VCI {vci:.0f}"
    return "normal", None, None


def _build_alert_frame(target_date: Optional[date_type] = None) -> pd.DataFrame:
    metrics = _prepare_district_metrics(target_date)
    if metrics.empty:
        metrics["alert_level"] = "normal"
        metrics["alert_type"] = None
        metrics["key_metric"] = None
        return metrics

    classified = metrics.apply(
        _classify_alert,
        axis=1,
        result_type="expand",
    )
    classified.columns = ["alert_level", "alert_type", "key_metric"]
    return pd.concat([metrics, classified], axis=1)


def _build_bucket(alerts_df: pd.DataFrame, severity: str) -> AlertBucket:
    subset = alerts_df[alerts_df["alert_level"] == severity]
    types = (
        subset["alert_type"]
        .dropna()
        .astype(str)
        .drop_duplicates()
        .sort_values()
        .tolist()
    )
    return AlertBucket(severity=severity, count=int(len(subset)), types=types)


def get_alerts_summary(target_date: Optional[date_type] = None) -> AlertsSummaryResponse:
    alerts_df = _build_alert_frame(target_date)
    return AlertsSummaryResponse(
        critical=_build_bucket(alerts_df, "critical"),
        high=_build_bucket(alerts_df, "high"),
        watch=_build_bucket(alerts_df, "watch"),
        normal=int((alerts_df["alert_level"] == "normal").sum()),
    )


def get_district_alerts(target_date: Optional[date_type] = None) -> DistrictAlertsResponse:
    alerts_df = _build_alert_frame(target_date)
    districts = [
        DistrictAlert(
            district_id=row.district_id,
            name=row.district_name,
            alert_level=row.alert_level,
            alert_type=row.alert_type,
            key_metric=row.key_metric,
        )
        for row in alerts_df.itertuples(index=False)
    ]
    return DistrictAlertsResponse(districts=districts)


def _get_temperature_df(target_date: Optional[date_type] = None) -> pd.DataFrame:
    def load_snapshot(date_override: Optional[date_type]):
        snapshot = timeseries_service.get_snapshot_map("temp_mean", date_override)
        if snapshot.empty and date_override is not None:
            # fall back to latest available
            snapshot = timeseries_service.get_snapshot_map("temp_mean", None)
        return snapshot

    base_snapshot = load_snapshot(target_date)
    if base_snapshot.empty:
        return pd.DataFrame(columns=["date", "district_id", "temp_mean", "temp_max"])

    base_snapshot["date"] = pd.to_datetime(base_snapshot["date"])
    base_snapshot["district_id"] = base_snapshot["district_id"].astype(str)
    base_snapshot = base_snapshot.rename(columns={"value": "temp_mean"})

    # Attach previous day snapshot for change calculations
    latest_date = base_snapshot["date"].max()
    previous_snapshot = timeseries_service.get_snapshot_map(
        "temp_mean", latest_date.date() - timedelta(days=1)
    )
    frames = [base_snapshot]
    if not previous_snapshot.empty:
        previous_snapshot["date"] = pd.to_datetime(previous_snapshot["date"])
        previous_snapshot["district_id"] = previous_snapshot["district_id"].astype(str)
        frames.append(previous_snapshot.rename(columns={"value": "temp_mean"}))

    combined = pd.concat(frames, ignore_index=True)

    # attach temp max for corresponding dates
    temp_max_frames = []
    for date_value in combined["date"].dt.date.unique():
        snapshot = timeseries_service.get_snapshot_map("temp_max", date_value)
        if snapshot.empty:
            continue
        snapshot["district_id"] = snapshot["district_id"].astype(str)
        snapshot = snapshot.rename(columns={"value": "temp_max"})
        snapshot["date"] = pd.to_datetime(snapshot["date"])
        temp_max_frames.append(snapshot)

    if temp_max_frames:
        max_df = pd.concat(temp_max_frames, ignore_index=True).drop(columns=["date"])
        combined = combined.merge(max_df, on="district_id", how="left")
    else:
        combined["temp_max"] = pd.NA

    return combined


def _get_rainfall_df(target_date: Optional[date_type] = None) -> pd.DataFrame:
    def load_snapshot(date_override: Optional[date_type]):
        snapshot = timeseries_service.get_snapshot_map("precipitation", date_override)
        if snapshot.empty and date_override is not None:
            snapshot = timeseries_service.get_snapshot_map("precipitation", None)
        return snapshot

    base_snapshot = load_snapshot(target_date)
    if base_snapshot.empty:
        return pd.DataFrame(columns=["date", "rainfall_mm"])

    base_snapshot["date"] = pd.to_datetime(base_snapshot["date"])
    frames = [
        base_snapshot.groupby("date")["value"].sum().reset_index().rename(
            columns={"value": "rainfall_mm"}
        )
    ]

    latest_date = frames[0]["date"].max()
    prev_snapshot = timeseries_service.get_snapshot_map(
        "precipitation", latest_date.date() - timedelta(days=1)
    )
    if not prev_snapshot.empty:
        prev_snapshot["date"] = pd.to_datetime(prev_snapshot["date"])
        frames.append(
            prev_snapshot.groupby("date")["value"].sum().reset_index().rename(
                columns={"value": "rainfall_mm"}
            )
        )

    return pd.concat(frames, ignore_index=True)


def _temperature_change_stats(
    temp_df: pd.DataFrame,
) -> Tuple[Dict[str, object], Dict[str, Optional[object]]]:
    metric = {"change": 0.0, "comparison": "yesterday", "unit": "°C"}
    meta: Dict[str, Optional[object]] = {
        "latest_date": None,
        "previous_date": None,
        "latest_mean": None,
        "previous_mean": None,
    }
    if temp_df.empty:
        return metric, meta

    latest_ts = temp_df["date"].max()
    meta["latest_date"] = (
        latest_ts.date() if isinstance(latest_ts, pd.Timestamp) else latest_ts
    )
    latest_mean = temp_df[temp_df["date"] == latest_ts]["temp_mean"].mean()
    meta["latest_mean"] = latest_mean

    previous_candidates = temp_df[temp_df["date"] < latest_ts]
    if previous_candidates.empty:
        return metric, meta

    previous_ts = previous_candidates["date"].max()
    meta["previous_date"] = (
        previous_ts.date() if isinstance(previous_ts, pd.Timestamp) else previous_ts
    )
    previous_mean = temp_df[temp_df["date"] == previous_ts]["temp_mean"].mean()
    meta["previous_mean"] = previous_mean

    if pd.notna(latest_mean) and pd.notna(previous_mean):
        metric["change"] = round(float(latest_mean - previous_mean), 1)

    return metric, meta


def _rainfall_change_stats(
    rain_df: pd.DataFrame,
) -> Tuple[Dict[str, object], Dict[str, Optional[object]]]:
    metric = {"change": 0.0, "comparison": "yesterday", "unit": "mm"}
    meta: Dict[str, Optional[object]] = {
        "latest_total": None,
        "previous_total": None,
        "latest_date": None,
    }
    if rain_df.empty:
        return metric, meta

    latest_date = rain_df["date"].max()
    meta["latest_date"] = (
        latest_date.date() if isinstance(latest_date, pd.Timestamp) else latest_date
    )
    latest_total = float(
        rain_df.loc[rain_df["date"] == latest_date, "rainfall_mm"].sum()
    )
    meta["latest_total"] = latest_total

    previous_candidates = rain_df[rain_df["date"] < latest_date]
    if not previous_candidates.empty:
        previous_date = previous_candidates["date"].max()
        previous_total = float(
            rain_df.loc[rain_df["date"] == previous_date, "rainfall_mm"].sum()
        )
        meta["previous_total"] = previous_total
        metric["change"] = round(latest_total - previous_total, 1)

    return metric, meta


def _month_to_date_summaries(
    temp_df: pd.DataFrame,
    rain_df: pd.DataFrame,
    reference_date: Optional[date_type] = None,
) -> Tuple[Optional[float], Optional[float]]:
    latest_temp: Optional[float] = None
    latest_rain: Optional[float] = None

    if not temp_df.empty:
        latest_ts = temp_df["date"].max()
        latest_temp = round(
            float(temp_df.loc[temp_df["date"] == latest_ts, "temp_mean"].mean()), 1
        )

    if not rain_df.empty:
        latest_ts = rain_df["date"].max()
        latest_rain = round(
            float(rain_df.loc[rain_df["date"] == latest_ts, "rainfall_mm"].sum()), 1
        )

    return latest_temp, latest_rain


def _compute_biggest_temp_jump(temp_df: pd.DataFrame) -> Dict[str, object]:
    result = {
        "district": "N/A",
        "province": "",
        "change": 0.0,
        "from_value": 0.0,
        "to_value": 0.0,
    }
    if temp_df.empty:
        return result

    latest_date = temp_df["date"].max()
    previous_candidates = temp_df[temp_df["date"] < latest_date]
    if previous_candidates.empty:
        return result
    previous_date = previous_candidates["date"].max()

    latest = temp_df[temp_df["date"] == latest_date][["district_id", "temp_max"]]
    previous = temp_df[temp_df["date"] == previous_date][["district_id", "temp_max"]]
    merged = latest.merge(
        previous,
        on="district_id",
        suffixes=("_latest", "_previous"),
    )
    if merged.empty:
        return result

    merged = merged.merge(_district_metadata(), on="district_id", how="left")
    merged["delta"] = merged["temp_max_latest"] - merged["temp_max_previous"]
    merged = merged.dropna(subset=["delta"])
    if merged.empty:
        return result

    row = merged.loc[merged["delta"].abs().idxmax()]
    result.update(
        {
            "district": row.district_name or "Unknown district",
            "province": row.province_name or "",
            "change": round(float(row.delta), 1),
            "from_value": round(float(row.temp_max_previous), 1),
            "to_value": round(float(row.temp_max_latest), 1),
        }
    )
    return result


def _alerts_change_value(
    latest_alerts: pd.DataFrame,
    previous_alerts: pd.DataFrame,
) -> int:
    latest_count = int((latest_alerts["alert_level"] != "normal").sum())
    previous_count = (
        int((previous_alerts["alert_level"] != "normal").sum())
        if not previous_alerts.empty
        else 0
    )
    return latest_count - previous_count


def _metric_fields(metric: Dict[str, object]) -> Dict[str, object]:
    return {
        "change": float(metric.get("change", 0.0)),
        "comparison": str(metric.get("comparison", "")),
        "unit": metric.get("unit"),
    }


def get_changes_payload(target_date: Optional[date_type] = None) -> ChangesResponse:
    latest_alerts = _build_alert_frame(target_date)
    temp_df = _get_temperature_df(target_date)
    rain_df = _get_rainfall_df(target_date)
    temp_metric, temp_meta = _temperature_change_stats(temp_df)
    rain_metric, rain_meta = _rainfall_change_stats(rain_df)
    reference_date = (
        target_date
        or temp_meta.get("latest_date")
        or rain_meta.get("latest_date")
        or date_type.today()
    )
    temp_month_mean, rain_month_total = _month_to_date_summaries(
        temp_df, rain_df, reference_date
    )

    previous_date = temp_meta.get("previous_date")
    previous_alerts = (
        _build_alert_frame(previous_date) if previous_date else pd.DataFrame()
    )
    alerts_delta = _alerts_change_value(latest_alerts, previous_alerts)

    biggest = _compute_biggest_temp_jump(temp_df)

    return ChangesResponse(
        temperature=ChangeMetric(**_metric_fields(temp_metric)),
        rainfall=ChangeMetric(**_metric_fields(rain_metric)),
        alerts=ChangeMetric(change=alerts_delta, comparison="yesterday", unit="districts"),
        biggest_change=BiggestChange(
            district=biggest["district"],
            variable="temperature",
            change=biggest["change"],
            from_value=biggest["from_value"],
            to_value=biggest["to_value"],
        ),
        latest_temperature_date=temp_meta.get("latest_date"),
        latest_rainfall_date=rain_meta.get("latest_date"),
        alerts_reference_date=temp_meta.get("latest_date"),
        temperature_month_mean=temp_month_mean,
        rainfall_month_total=rain_month_total,
    )


def _overall_severity(summary: Dict[str, AlertBucket]) -> str:
    if summary["critical"].count:
        return "critical"
    if summary["high"].count:
        return "high"
    if summary["watch"].count:
        return "watch"
    return "normal"


def _format_alert_type(alert_type: Optional[str]) -> str:
    if not alert_type:
        return "stable conditions"
    return alert_type.replace("_", " ")


def _select_top_alert(alerts_df: pd.DataFrame) -> Optional[pd.Series]:
    candidates = alerts_df[alerts_df["alert_level"] != "normal"].copy()
    if candidates.empty:
        return None
    candidates["priority"] = candidates["alert_level"].map(ALERT_PRIORITY)
    candidates = candidates.sort_values(["priority", "district_name"])
    return candidates.iloc[0]


def _compose_narrative(
    summary: Dict[str, AlertBucket],
    temp_metric: Dict[str, object],
    rain_metric: Dict[str, object],
    top_alert: Optional[pd.Series],
    overall_severity: str,
) -> str:
    parts: List[str] = []
    critical_count = summary["critical"].count
    high_count = summary["high"].count

    if top_alert is not None:
        label = _format_alert_type(top_alert.alert_type)
        metric_text = top_alert.key_metric or "elevated readings"
        parts.append(
            f"{critical_count} critical and {high_count} high-risk districts, led by "
            f"{top_alert.district_name} in {top_alert.province_name} with {label} ({metric_text})."
        )
    else:
        parts.append("No districts currently meet critical alert thresholds.")

    temp_change = float(temp_metric.get("change", 0.0))
    if temp_change:
        direction = "higher" if temp_change > 0 else "lower"
        parts.append(
            f"Average temperature is {abs(temp_change):.1f}°C {direction} than yesterday."
        )

    rain_change = float(rain_metric.get("change", 0.0))
    if rain_change:
        direction = "higher" if rain_change > 0 else "lower"
        parts.append(
            f"Rainfall over the last 30 days is {abs(rain_change):.1f} mm {direction} compared to the previous month."
        )

    if overall_severity in ("critical", "high"):
        parts.append("Immediate provincial coordination is advised for impacted districts.")
    else:
        parts.append("Monitoring should continue for watch-listed districts.")

    return " ".join(parts)


def _recommendations(overall_severity: str, primary_issue: str) -> List[str]:
    issue = primary_issue.lower()
    if overall_severity in ("critical", "high"):
        if "drought" in issue or "vegetation" in issue:
            return ["Deploy water relief operations", "Support fodder and crop protection"]
        if "heat" in issue or "temp" in issue:
            return ["Issue heat advisories", "Activate cooling shelters and health checks"]
        return ["Activate rapid response teams", "Coordinate with provincial NDMA cells"]
    return ["Maintain situational monitoring", "Share updates with provincial focal persons"]


def _affected_population(alerts_df: pd.DataFrame) -> int:
    """Sum census population for districts that are not in the normal bucket."""
    flagged = alerts_df.loc[alerts_df["alert_level"] != "normal", "district_id"].astype(str)
    demographics = region_service.get_all_demographics().get("districts", {})
    total = 0
    for district_id in flagged:
        record = demographics.get(district_id) or {}
        population = record.get("population")
        if isinstance(population, (int, float)):
            total += int(population)
    return total


def get_ai_brief_payload(target_date: Optional[date_type] = None) -> AIBriefResponse:
    alerts_df = _build_alert_frame(target_date)
    summary = {
        "critical": _build_bucket(alerts_df, "critical"),
        "high": _build_bucket(alerts_df, "high"),
        "watch": _build_bucket(alerts_df, "watch"),
    }
    severity = _overall_severity(summary)
    temp_metric, _ = _temperature_change_stats(_get_temperature_df(target_date))
    rain_metric, _ = _rainfall_change_stats(_get_rainfall_df(target_date))
    top_alert = _select_top_alert(alerts_df)
    primary_issue = top_alert.alert_type if top_alert is not None else "stability"
    narrative = _compose_narrative(summary, temp_metric, rain_metric, top_alert, severity)
    affected = _affected_population(alerts_df)

    return AIBriefResponse(
        narrative=narrative,
        generated_at=datetime.utcnow(),
        severity=severity,
        primary_issue=primary_issue or "stability",
        affected_population=affected,
        recommendations=_recommendations(severity, primary_issue or ""),
    )

