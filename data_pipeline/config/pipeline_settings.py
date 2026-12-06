"""Default settings for pipeline jobs."""

from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def resolve_data_dir() -> Path:
    """Resolve DATA_DIR, anchoring relative values at the repository root."""
    configured = os.getenv("DATA_DIR", "data").strip()
    if not configured:
        configured = "data"

    path = Path(configured).expanduser()
    if not path.is_absolute():
        path = REPO_ROOT / path
    return path.resolve()


def is_gee_enabled() -> bool:
    """Earth Engine is enabled by default; reject unrecognized flag values."""
    configured = os.getenv("GEE_ENABLED")
    if configured is None:
        return True

    value = configured.strip().lower()
    if value in {"1", "true", "yes", "on"}:
        return True
    if value in {"0", "false", "no", "off"}:
        return False
    raise ValueError("GEE_ENABLED must be a boolean value (true/false).")


GEE_PROJECT_ID = os.getenv("GEE_PROJECT_ID", "climate-portal-475215").strip()
DATA_DIR = resolve_data_dir()
TEMP_OUTPUT = DATA_DIR / "timeseries" / "temperature"

LOOKBACK_DAYS = 30
