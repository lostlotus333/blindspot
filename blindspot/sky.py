"""Data for the interactive sky map.

Every active satellite in CelesTrak's 'active' group, so the map shows the real share of six-digit
objects (about 7%), not a flattering sample. Each object carries its real orbital elements, so the
browser can animate it, and its catalog facts from SATCAT, so a click can explain what it is.

Six-digit objects (and two familiar anchors) are stored as full rows (SKY_FIELDS) with SATCAT's apogee,
perigee and period. The ~16,000 five-digit objects use COMPACT_FIELDS: no SATCAT orbit summary and the
epoch as integer microseconds since 1970, to keep the payload small enough to embed in the offline report.
Both carry every OMM element, so the browser can show any satellite's OMM record and rebuild its TLE exactly.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from .config import ALPHA5_MAX, FIRST_SIX_DIGIT_NUMBER, Settings
from .census import TYPE_LABELS
from .ingest import GP_ACTIVE_FILE, SATCAT_FILE, DataError, load_gp, load_satcat
from .store import iso_now, read_json, write_json
from .tle import TLEFormatError, alpha5_encode, parse_omm_epoch

SKY_FILE = "sky.json"
ALWAYS_INCLUDE = (25_544, 20_580)  # ISS and Hubble: familiar anchors, kept with full details

SKY_FIELDS = (
    "catalog_number", "name", "object_id", "alpha5", "type", "owner", "launch_date",
    "epoch", "mean_motion", "eccentricity", "inclination", "ra_of_asc_node", "arg_of_pericenter",
    "mean_anomaly", "apogee_km", "perigee_km", "period_min",
    # The rest are only needed to rebuild the object's TLE in the browser (object details panel).
    "bstar", "mean_motion_dot", "mean_motion_ddot", "element_set_no", "rev_at_epoch",
)
COMPACT_FIELDS = (
    "catalog_number", "name", "object_id", "type", "owner", "launch_date", "epoch_us",
    "mean_motion", "eccentricity", "inclination", "ra_of_asc_node", "arg_of_pericenter", "mean_anomaly",
    "bstar", "mean_motion_dot", "mean_motion_ddot", "element_set_no", "rev_at_epoch",
)


def _number(record: dict[str, Any], key: str, default: float = 0.0) -> float:
    try:
        return float(record.get(key, default))
    except (TypeError, ValueError):
        return default


def _float_or_none(value: str | None) -> float | None:
    try:
        return float(value) if value not in (None, "") else None
    except ValueError:
        return None


def _row(record: dict[str, Any], satcat_row: dict[str, str] | None) -> list[Any] | None:
    try:
        catnr = int(record["NORAD_CAT_ID"])
        epoch = parse_omm_epoch(record["EPOCH"]).isoformat(timespec="microseconds")
        elements = [round(float(record[key]), 8) for key in (
            "MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE", "ARG_OF_PERICENTER", "MEAN_ANOMALY")]
    except (KeyError, TypeError, ValueError, TLEFormatError):
        return None  # skip a malformed record rather than breaking the whole map
    if elements[0] <= 0 or not 0 <= elements[1] < 1:
        return None
    try:
        alpha5 = alpha5_encode(catnr) if catnr <= ALPHA5_MAX else None
    except TLEFormatError:
        alpha5 = None
    info = satcat_row or {}
    return [
        catnr, str(record.get("OBJECT_NAME", "")).strip(), str(record.get("OBJECT_ID", "")).strip(), alpha5,
        TYPE_LABELS.get(info.get("OBJECT_TYPE", ""), "Unknown"), info.get("OWNER", ""), info.get("LAUNCH_DATE", ""),
        epoch, *elements,
        _float_or_none(info.get("APOGEE")), _float_or_none(info.get("PERIGEE")), _float_or_none(info.get("PERIOD")),
        _number(record, "BSTAR"), _number(record, "MEAN_MOTION_DOT"), _number(record, "MEAN_MOTION_DDOT"),
        int(_number(record, "ELEMENT_SET_NO", 999)), int(_number(record, "REV_AT_EPOCH")),
    ]


def _compact_row(row: list[Any]) -> list[Any]:
    """Cut a full row down to COMPACT_FIELDS. Values are kept exactly as published (no extra rounding)."""
    full = dict(zip(SKY_FIELDS, row))
    epoch = datetime.fromisoformat(full["epoch"])
    epoch_us = (epoch - datetime(1970, 1, 1, tzinfo=epoch.tzinfo)) // timedelta(microseconds=1)
    return [full[name] if name != "epoch_us" else epoch_us for name in COMPACT_FIELDS]


def build_sky(satcat: list[dict[str, str]], gp_active: list[dict[str, Any]]) -> dict[str, Any]:
    by_number = {int(row["NORAD_CAT_ID"]): row for row in satcat}
    ordered = sorted(gp_active, key=lambda r: int(r["NORAD_CAT_ID"]))
    full_rows, compact_rows = [], []
    for record in ordered:
        catnr = int(record["NORAD_CAT_ID"])
        row = _row(record, by_number.get(catnr))
        if row is None:
            continue
        if catnr >= FIRST_SIX_DIGIT_NUMBER or catnr in ALWAYS_INCLUDE:
            full_rows.append(row)
        else:
            compact_rows.append(_compact_row(row))
    six_rows = sum(1 for row in full_rows if row[0] >= FIRST_SIX_DIGIT_NUMBER)
    six_active = sum(1 for r in gp_active if int(r["NORAD_CAT_ID"]) >= FIRST_SIX_DIGIT_NUMBER)
    return {
        "generated_at": iso_now(),
        "source": "CelesTrak GP 'active' group (orbits) and SATCAT (catalog facts)",
        "fields": list(SKY_FIELDS),
        "compact_fields": list(COMPACT_FIELDS),
        "counts": {
            "active_total": len(gp_active),
            "six_digit_active": six_active,
            "five_digit_active": len(gp_active) - six_active,
            "six_digit_shown": six_rows,
            "five_digit_shown": len(full_rows) - six_rows + len(compact_rows),
        },
        "objects": full_rows,
        "objects_compact": compact_rows,
    }


def run_sky(settings: Settings) -> dict[str, Any]:
    gp_path = settings.raw_dir / GP_ACTIVE_FILE
    if not gp_path.exists():
        raise DataError("No active-satellite orbit data yet. Run `python -m blindspot census` first.")
    result = build_sky(load_satcat(settings.raw_dir / SATCAT_FILE), load_gp(gp_path))
    write_json(settings.results_dir / SKY_FILE, result, compact=True)  # ~17k rows: keep it small
    return result


def library_views(audit: dict[str, Any] | None) -> list[dict[str, Any]]:
    """How each audited library version handled the six-digit test object, grouped by library."""
    if not audit:
        return []
    groups: dict[str, dict[str, Any]] = {}
    for run in audit.get("runs", []):
        if run.get("status") != "ok":
            continue
        result = run.get("result") or {}
        group = groups.setdefault(run["library"], {"library": run["library"],
                                                    "display_name": run.get("display_name", run["library"]),
                                                    "versions": []})
        group["versions"].append({
            "version": run.get("version"), "verdict": result.get("verdict"),
            "alpha5": result.get("alpha5"), "omm": result.get("omm"),
            "seen_id": result.get("alpha5_satnum_seen"), "silent_failure": bool(result.get("silent_failure")),
            "stale_warning": bool(result.get("stale_warning")), "paired": run.get("paired") or {},
        })
    return list(groups.values())


def load_sky(settings: Settings, audit: dict[str, Any] | None = None) -> dict[str, Any] | None:
    sky = read_json(settings.results_dir / SKY_FILE)
    if sky is None:
        return None
    sky["library_views"] = library_views(audit)
    sky["audit_target"] = (audit or {}).get("target")
    return sky
