"""Build the audit fixtures from real orbit data.

Fixtures contain the same six-digit object in two encodings (Alpha-5 TLE and OMM JSON),
a five-digit control object, the reference positions every library is compared against,
and a 'stale' scenario that propagates 30 days past epoch.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from .config import FIRST_SIX_DIGIT_NUMBER, Settings
from .ingest import GP_ACTIVE_FILE, DataError, find_gp_record, load_gp
from .reference import check_time_for, julian_parts, satrec_from_omm, teme_position_km
from .store import iso_now, read_json, write_json
from .tle import omm_to_tle, parse_omm_epoch

DEFAULT_TARGET = 100_000          # Saramago, the first six-digit object
DEFAULT_CONTROL = 25_544          # ISS
STALE_DAYS = 30


def _time_block(moment) -> dict[str, Any]:
    jd, fr = julian_parts(moment)
    return {"iso": moment.isoformat(), "jd": jd, "fr": fr}


def _object_block(record: dict[str, Any]) -> dict[str, Any]:
    line1, line2 = omm_to_tle(record)
    sat = satrec_from_omm(record)
    check = check_time_for(record)
    stale = parse_omm_epoch(record["EPOCH"]) + timedelta(days=STALE_DAYS)
    return {
        "catalog_number": int(record["NORAD_CAT_ID"]),
        "name": record.get("OBJECT_NAME", ""),
        "epoch": record["EPOCH"],
        "tle": [line1, line2],
        "omm": record,
        "check_time": _time_block(check),
        "reference_position_km": teme_position_km(sat, check),
        "stale_time": _time_block(stale),
    }


def build_fixtures(settings: Settings, target: int = DEFAULT_TARGET, control: int = DEFAULT_CONTROL,
                   allow_fetch: bool = True) -> dict[str, Any]:
    if target < FIRST_SIX_DIGIT_NUMBER:
        raise ValueError(f"Target must be a six-digit catalog number (>= {FIRST_SIX_DIGIT_NUMBER}), got {target}")
    try:
        target_record = find_gp_record(settings, target, allow_fetch=allow_fetch)
    except DataError:
        # Fall back to the lowest-numbered active six-digit object so the audit can still run.
        active_path = settings.raw_dir / GP_ACTIVE_FILE
        candidates = sorted((r for r in load_gp(active_path) if int(r["NORAD_CAT_ID"]) >= FIRST_SIX_DIGIT_NUMBER),
                            key=lambda r: int(r["NORAD_CAT_ID"])) if active_path.exists() else []
        if not candidates:
            raise
        target_record = candidates[0]
    control_record = find_gp_record(settings, control, allow_fetch=allow_fetch)

    fixtures = {
        "generated_at": iso_now(),
        "stale_days": STALE_DAYS,
        "position_tolerance_km": 5.0,
        "target": _object_block(target_record),
        "control": _object_block(control_record),
    }
    write_json(settings.fixtures_path, fixtures)
    return fixtures


def load_fixtures(settings: Settings) -> dict[str, Any]:
    fixtures = read_json(settings.fixtures_path)
    if fixtures is None:
        raise DataError("No fixtures yet. Run `python -m blindspot fixtures` first.")
    return fixtures
