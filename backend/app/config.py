"""Application configuration for the backend (loaded from environment variables)."""

from __future__ import annotations

from pathlib import Path
from typing import List, Optional

from pydantic import Field, computed_field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = Path(__file__).resolve().parents[1]
ENV_FILE = BACKEND_DIR / ".env"  # backend/.env
DEFAULT_DATA_DIR = ROOT_DIR / "data"

class Settings(BaseSettings):
    """Application configuration loaded from environment variables."""

    data_dir: Path = Field(default=DEFAULT_DATA_DIR, validation_alias="DATA_DIR")
    api_title: str = "Pakistan Climate Portal API"
    api_version: str = "1.0.0"
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    cors_origins_raw: str = Field(
        default="http://localhost:5173,http://127.0.0.1:5173, https://pak-climate-watch.onrender.com",
        validation_alias="CORS_ORIGINS",
        description="Comma-separated list of allowed CORS origins.",
    )
    redis_url: str = "redis://localhost:6379/0"
    cache_ttl: int = 3600
    log_level: str = "INFO"

    # DuckDB otherwise sizes itself from the host, not the container limit.
    duckdb_memory_limit: str = "256MB"
    duckdb_threads: int = 1

    # Google Earth Engine
    gee_enabled: bool = True
    gee_project_id: Optional[str] = None

    @field_validator("data_dir", mode="before")
    @classmethod
    def normalize_data_dir(cls, value: object) -> Path:
        """
        Normalize DATA_DIR:
        - Allow string paths
        - If relative, interpret relative to repo root
        """
        if value is None:
            return DEFAULT_DATA_DIR
        path = Path(str(value)).expanduser()
        if not path.is_absolute():
            path = (ROOT_DIR / path).resolve()
        return path

    @model_validator(mode="after")
    def validate_gee_settings(self) -> "Settings":
        """Keep the API usable even when GEE isn't configured (common in local dev)."""
        if self.gee_enabled and not self.gee_project_id:
            # Don't crash the whole API for missing optional live-data config.
            # Timeseries endpoints can still serve from local Parquet or return clean 404s.
            self.gee_enabled = False

        # Guardrail: if DATA_DIR is set wrong, fall back to the repo's ./data when possible.
        # This prevents 500s when the user launches uvicorn from a different working directory.
        required_region_files = [
            "vector/regions/pakistan-districts.mapped.parquet",
            "vector/regions/pakistan-districts.parquet",
        ]
        if not any((self.data_dir / rel).exists() for rel in required_region_files):
            if any((DEFAULT_DATA_DIR / rel).exists() for rel in required_region_files):
                self.data_dir = DEFAULT_DATA_DIR
        return self

    @computed_field  # type: ignore[misc]
    @property
    def cors_origins(self) -> List[str]:
        """Normalized CORS origins as a list (derived from CORS_ORIGINS)."""
        raw = str(getattr(self, "cors_origins_raw", ""))
        return [origin.strip() for origin in raw.split(",") if origin.strip()]

    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )


settings = Settings()
