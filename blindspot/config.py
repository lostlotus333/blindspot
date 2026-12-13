"""Central configuration: paths, environment variables and project constants."""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import date
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

# The day the US satellite catalog passed 99,999 (Saramago became #100000).
HEADLINE_DATE = date(2026, 7, 11)

# Catalog-number ranges (US SATCAT conventions).
FIRST_SIX_DIGIT_NUMBER = 100_000
ANALYST_RANGE_START = 270_000
ALPHA5_MAX = 339_999

CELESTRAK_SATCAT_URL = "https://celestrak.org/pub/satcat.csv"
CELESTRAK_GP_ACTIVE_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json"
CELESTRAK_GP_CATNR_URL = "https://celestrak.org/NORAD/elements/gp.php?CATNR={catnr}&FORMAT=json"


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"Environment variable {name} must be a number, got {raw!r}") from exc
    if value < 0:
        raise ValueError(f"Environment variable {name} must be >= 0, got {value}")
    return value


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    cache_hours: float
    github_token: str | None
    user_agent: str
    http_timeout_s: float
    read_only: bool = False

    @property
    def raw_dir(self) -> Path:
        return self.data_dir / "raw"

    @property
    def results_dir(self) -> Path:
        return self.data_dir / "results"

    @property
    def envs_dir(self) -> Path:
        return self.data_dir / "envs"

    @property
    def fixtures_path(self) -> Path:
        return self.data_dir / "fixtures.json"

    def ensure_dirs(self) -> None:
        for path in (self.data_dir, self.raw_dir, self.results_dir, self.envs_dir):
            path.mkdir(parents=True, exist_ok=True)


def load_settings() -> Settings:
    data_dir = Path(os.environ.get("BLINDSPOT_DATA_DIR", PROJECT_ROOT / "data")).expanduser().resolve()
    token = os.environ.get("GITHUB_TOKEN") or None
    contact = os.environ.get("BLINDSPOT_CONTACT", "https://github.com/")
    return Settings(
        data_dir=data_dir,
        cache_hours=_env_float("BLINDSPOT_CACHE_HOURS", 2.0),
        github_token=token,
        user_agent=f"Blindspot/1.0 (orbit-tooling audit; {contact})",
        http_timeout_s=_env_float("BLINDSPOT_HTTP_TIMEOUT", 60.0),
        read_only=os.environ.get("BLINDSPOT_READ_ONLY", "").strip().lower() in ("1", "true", "yes", "on"),
    )
