"""Download and load CelesTrak catalog (SATCAT) and orbit (GP/OMM) data."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path
from typing import Any

from .config import (CELESTRAK_GP_ACTIVE_URL, CELESTRAK_GP_CATNR_URL, CELESTRAK_SATCAT_URL, Settings)
from .http import CachedFile, FetchError, NoDataError, fetch_cached

SATCAT_FILE = "satcat.csv"
GP_ACTIVE_FILE = "gp_active.json"
SATCAT_REQUIRED_COLUMNS = ("OBJECT_NAME", "OBJECT_ID", "NORAD_CAT_ID", "OBJECT_TYPE",
                           "OPS_STATUS_CODE", "LAUNCH_DATE", "DECAY_DATE", "DATA_STATUS_CODE")


class DataError(RuntimeError):
    """Downloaded data is missing or not in the expected shape."""


def fetch_satcat(settings: Settings, force: bool = False) -> CachedFile:
    return fetch_cached(settings, CELESTRAK_SATCAT_URL, SATCAT_FILE, force=force)


def fetch_gp_active(settings: Settings, force: bool = False) -> CachedFile:
    return fetch_cached(settings, CELESTRAK_GP_ACTIVE_URL, GP_ACTIVE_FILE, force=force, validate_json=True)


def fetch_gp_object(settings: Settings, catnr: int, force: bool = False) -> CachedFile:
    if catnr <= 0:
        raise ValueError(f"Catalog number must be positive, got {catnr}")
    return fetch_cached(settings, CELESTRAK_GP_CATNR_URL.format(catnr=catnr), f"gp_{catnr}.json",
                        force=force, validate_json=True)


def parse_satcat(text: str) -> list[dict[str, str]]:
    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames is None:
        raise DataError("SATCAT file is empty")
    missing = [col for col in SATCAT_REQUIRED_COLUMNS if col not in reader.fieldnames]
    if missing:
        raise DataError(f"SATCAT is missing expected columns: {', '.join(missing)}")
    rows = []
    for row in reader:
        raw = (row.get("NORAD_CAT_ID") or "").strip()
        if not raw.isdigit():
            continue
        rows.append({key: (value or "").strip() for key, value in row.items() if key})
    if not rows:
        raise DataError("SATCAT contained no usable rows")
    return rows


def load_satcat(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        raise DataError(f"{path} not found. Run `python -m blindspot fetch` first.")
    return parse_satcat(path.read_text(encoding="utf-8", errors="replace"))


def load_gp(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        raise DataError(f"{path} not found. Run `python -m blindspot fetch` first.")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise DataError(f"{path} is not valid JSON") from exc
    if not isinstance(data, list):
        raise DataError(f"{path} does not contain a list of GP records")
    return [record for record in data if isinstance(record, dict) and "NORAD_CAT_ID" in record]


def find_gp_record(settings: Settings, catnr: int, allow_fetch: bool = True) -> dict[str, Any]:
    """Find the latest GP record for a catalog number: active group first, then a per-object query."""
    active_path = settings.raw_dir / GP_ACTIVE_FILE
    if active_path.exists():
        for record in load_gp(active_path):
            if int(record["NORAD_CAT_ID"]) == catnr:
                return record
    satcat_path = settings.raw_dir / SATCAT_FILE
    if satcat_path.exists() and catnr not in _catalog_numbers(satcat_path):
        raise DataError(f"No orbit data for #{catnr}: that number isn't in the satellite catalog yet.")
    object_path = settings.raw_dir / f"gp_{catnr}.json"
    if allow_fetch:
        try:
            object_path = fetch_gp_object(settings, catnr).path
        except NoDataError as exc:
            raise DataError(f"No orbit data for #{catnr}. "
                            "It may have re-entered, or its orbit may not be published.") from exc
        except FetchError:
            if not object_path.exists():
                raise
    if object_path.exists():
        records = load_gp(object_path)
        if records:
            return records[0]
    raise DataError(f"No orbit data for #{catnr}. It may have re-entered, or its orbit may not be published.")


_CATALOG_CACHE: dict[str, Any] = {}


def _catalog_numbers(path: Path) -> set[int]:
    """Catalog numbers in the cached SATCAT, re-read only when the file changes."""
    stamp = (str(path), path.stat().st_mtime)
    if _CATALOG_CACHE.get("stamp") != stamp:
        _CATALOG_CACHE["numbers"] = {int(row["NORAD_CAT_ID"]) for row in load_satcat(path)}
        _CATALOG_CACHE["stamp"] = stamp
    return _CATALOG_CACHE["numbers"]
