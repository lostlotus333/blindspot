"""Feature 1: the Blindspot Counter.

Counts catalogued objects that legacy TLE-only software cannot represent
(catalog numbers >= 100000) and puts them in context.
"""

from __future__ import annotations

from collections import Counter
from datetime import date
from typing import Any

from .config import ANALYST_RANGE_START, FIRST_SIX_DIGIT_NUMBER, HEADLINE_DATE, Settings
from .http import cache_info
from .ingest import GP_ACTIVE_FILE, load_gp, load_satcat, SATCAT_FILE
from .store import append_jsonl, iso_now, read_json, read_jsonl, utc_today, write_json

TYPE_LABELS = {"PAY": "Payload", "R/B": "Rocket body", "DEB": "Debris", "UNK": "Unknown"}
ACTIVE_STATUS_CODES = {"+", "P", "B", "S", "X"}


def _in_orbit(row: dict[str, str]) -> bool:
    if row.get("DECAY_DATE"):
        return False
    center = row.get("ORBIT_CENTER")
    return center in (None, "", "EA")


def _has_elements(row: dict[str, str]) -> bool:
    # NCE = no current elements, NIE = no initial elements, NEA = no elements available.
    return row.get("DATA_STATUS_CODE", "") == ""


def days_since_headline(today: date | None = None) -> int:
    return ((today or utc_today()) - HEADLINE_DATE).days


def compute_census(satcat: list[dict[str, str]], gp_active: list[dict[str, Any]] | None,
                   today: date | None = None) -> dict[str, Any]:
    today = today or utc_today()
    in_orbit = [row for row in satcat if _in_orbit(row)]
    tracked = [row for row in in_orbit if _has_elements(row)]
    blind = [row for row in tracked if int(row["NORAD_CAT_ID"]) >= FIRST_SIX_DIGIT_NUMBER]
    blind_regular = [row for row in blind if int(row["NORAD_CAT_ID"]) < ANALYST_RANGE_START]

    all_six_digit = [int(row["NORAD_CAT_ID"]) for row in satcat
                     if FIRST_SIX_DIGIT_NUMBER <= int(row["NORAD_CAT_ID"]) < ANALYST_RANGE_START]
    highest = max(all_six_digit) if all_six_digit else None
    assigned = (highest - FIRST_SIX_DIGIT_NUMBER + 1) if highest is not None else 0
    days = max(days_since_headline(today), 1)
    per_week = round(assigned / days * 7, 1)

    by_type = Counter(TYPE_LABELS.get(row.get("OBJECT_TYPE", ""), "Unknown") for row in blind)

    if gp_active is not None:
        active_blind = sum(1 for rec in gp_active if int(rec["NORAD_CAT_ID"]) >= FIRST_SIX_DIGIT_NUMBER)
        active_total = len(gp_active)
        active_source = "CelesTrak GP 'active' group"
    else:
        active_rows = [row for row in tracked if row.get("OBJECT_TYPE") == "PAY"
                       and row.get("OPS_STATUS_CODE") in ACTIVE_STATUS_CODES]
        active_blind = sum(1 for row in active_rows if int(row["NORAD_CAT_ID"]) >= FIRST_SIX_DIGIT_NUMBER)
        active_total = len(active_rows)
        active_source = "SATCAT operational-status codes"

    reconciliation = _reconcile_active(satcat, gp_active, blind) if gp_active is not None else None

    newest = sorted(blind_regular, key=lambda row: int(row["NORAD_CAT_ID"]), reverse=True)[:12]
    return {
        "generated_at": iso_now(),
        "as_of_date": today.isoformat(),
        "headline_date": HEADLINE_DATE.isoformat(),
        "days_since_headline": days_since_headline(today),
        "blind_in_orbit": len(blind),
        "blind_analyst_range": len(blind) - len(blind_regular),
        "tracked_in_orbit": len(tracked),
        "blind_share_pct": round(100 * len(blind) / len(tracked), 2) if tracked else 0.0,
        "blind_by_type": dict(by_type.most_common()),
        "active_payloads_blind": active_blind,
        "active_payloads_total": active_total,
        "active_source": active_source,
        "active_reconciliation": reconciliation,
        "highest_catalog_number": highest,
        "numbers_assigned_since_headline": assigned,
        "assigned_per_week": per_week,
        "newest_blind_objects": [
            {
                "catalog_number": int(row["NORAD_CAT_ID"]),
                "name": row.get("OBJECT_NAME", ""),
                "object_id": row.get("OBJECT_ID", ""),
                "type": TYPE_LABELS.get(row.get("OBJECT_TYPE", ""), "Unknown"),
                "launch_date": row.get("LAUNCH_DATE", ""),
                "owner": row.get("OWNER", ""),
            }
            for row in newest
        ],
    }


def _reconcile_active(satcat: list[dict[str, str]], gp_active: list[dict[str, Any]],
                      blind: list[dict[str, str]]) -> dict[str, Any]:
    """Explain why CelesTrak's active six-digit count differs from the census's six-digit payload count.

    The active list is CelesTrak's choice of working satellites; the census counts SATCAT objects that
    orbit the Earth on their own. Docked spacecraft (SATCAT orbit centre = a space station) and the odd
    non-payload in the active list account for the difference.
    """
    by_number = {int(row["NORAD_CAT_ID"]): row for row in satcat}
    active_six = sorted(int(r["NORAD_CAT_ID"]) for r in gp_active
                        if int(r["NORAD_CAT_ID"]) >= FIRST_SIX_DIGIT_NUMBER)
    active_set = set(active_six)
    by_type = Counter(TYPE_LABELS.get(by_number.get(n, {}).get("OBJECT_TYPE", ""), "Not in SATCAT")
                      for n in active_six)
    docked = [n for n in active_six if by_number.get(n, {}).get("OBJECT_TYPE") == "PAY"
              and not by_number[n].get("DECAY_DATE") and not _in_orbit(by_number[n])]
    census_payloads = [row for row in blind if row.get("OBJECT_TYPE") == "PAY"]
    not_active = [int(row["NORAD_CAT_ID"]) for row in census_payloads if int(row["NORAD_CAT_ID"]) not in active_set]
    return {
        "active_six_digit": len(active_six),
        "active_by_type": dict(by_type.most_common()),
        "active_payloads_docked": len(docked),
        "census_payloads": len(census_payloads),
        "census_payloads_not_in_active_list": len(not_active),
    }


def data_sources(settings: Settings) -> dict[str, Any]:
    """When each input was downloaded, and whether a failed download left an older copy in use."""
    sources = {}
    for key, filename, label in (("satcat", SATCAT_FILE, "CelesTrak SATCAT"),
                                 ("gp_active", GP_ACTIVE_FILE, "CelesTrak GP (active satellites)")):
        info = cache_info(settings.raw_dir / filename)
        if info:
            sources[key] = {"label": label, "url": info.get("url"), "fetched_at": info.get("fetched_at"),
                            "stale": info["stale"], "last_failed_at": info.get("last_failed_at")}
    return sources


def run_census(settings: Settings) -> dict[str, Any]:
    satcat = load_satcat(settings.raw_dir / SATCAT_FILE)
    gp_path = settings.raw_dir / GP_ACTIVE_FILE
    gp_active = load_gp(gp_path) if gp_path.exists() else None
    result = compute_census(satcat, gp_active)
    result["data_sources"] = data_sources(settings)
    write_json(settings.results_dir / "census.json", result)

    # One history point per download: re-running the census on cached data adds nothing new.
    data_at = (result["data_sources"].get("satcat") or {}).get("fetched_at") or result["generated_at"]
    history_path = settings.results_dir / "census_history.jsonl"
    previous = read_jsonl(history_path)
    if not previous or previous[-1].get("data_at") != data_at:
        append_jsonl(history_path, {
            "at": result["generated_at"], "data_at": data_at, "blind_in_orbit": result["blind_in_orbit"],
            "active_payloads_blind": result["active_payloads_blind"],
        })
    return result


def dedupe_history(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Collapse repeated points from the same download (older files have no `data_at`, so use the values)."""
    out: list[dict[str, Any]] = []
    for record in records:
        key = record.get("data_at") or (record.get("blind_in_orbit"), record.get("active_payloads_blind"),
                                        str(record.get("at", ""))[:10])
        if out and (out[-1].get("data_at") or (out[-1].get("blind_in_orbit"), out[-1].get("active_payloads_blind"),
                                               str(out[-1].get("at", ""))[:10])) == key:
            continue
        out.append(record)
    return out


def load_census(settings: Settings) -> dict[str, Any] | None:
    result = read_json(settings.results_dir / "census.json")
    if result is not None:
        result["history"] = dedupe_history(read_jsonl(settings.results_dir / "census_history.jsonl"))[-60:]
        result["days_since_headline"] = days_since_headline()
        result["data_sources"] = data_sources(settings) or result.get("data_sources", {})
    return result
