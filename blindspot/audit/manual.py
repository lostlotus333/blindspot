"""Manually recorded audit results for tools that cannot be probed automatically (e.g. Gpredict)."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

from ..config import Settings
from ..store import iso_now, read_json, write_json

OUTCOMES = ("pass", "crash", "wrong_id", "bad_orbit", "unsupported", "not_tested")


class ManualResultError(ValueError):
    pass


def _validate(entry: dict[str, Any]) -> dict[str, Any]:
    tool = str(entry.get("tool", "")).strip()
    version = str(entry.get("version", "")).strip()
    if not tool or len(tool) > 80:
        raise ManualResultError("tool is required (max 80 characters)")
    if not version or len(version) > 40:
        raise ManualResultError("version is required (max 40 characters)")
    alpha5 = str(entry.get("alpha5", "")).strip()
    omm = str(entry.get("omm", "not_tested")).strip() or "not_tested"
    for name, value in (("alpha5", alpha5), ("omm", omm)):
        if value not in OUTCOMES:
            raise ManualResultError(f"{name} must be one of: {', '.join(OUTCOMES)}")
    evidence = str(entry.get("evidence_url", "")).strip()
    if evidence:
        parsed = urlparse(evidence)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ManualResultError("evidence_url must be an http(s) URL")
    stale = entry.get("stale_warning")
    if stale not in (True, False, None):
        raise ManualResultError("stale_warning must be true, false or null")
    return {
        "tool": tool, "version": version, "alpha5": alpha5, "omm": omm, "stale_warning": stale,
        "evidence_url": evidence, "notes": str(entry.get("notes", "")).strip()[:500],
        "verdict": "sees" if "pass" in (alpha5, omm) else "blind",
        "recorded_at": iso_now(),
    }


def load_manual(settings: Settings) -> list[dict[str, Any]]:
    return read_json(settings.results_dir / "manual.json") or []


def record_manual(settings: Settings, entry: dict[str, Any]) -> dict[str, Any]:
    clean = _validate(entry)
    entries = [e for e in load_manual(settings)
               if not (e["tool"].lower() == clean["tool"].lower() and e["version"] == clean["version"])]
    entries.append(clean)
    write_json(settings.results_dir / "manual.json", entries)
    return clean


def delete_manual(settings: Settings, tool: str, version: str) -> bool:
    entries = load_manual(settings)
    kept = [e for e in entries if not (e["tool"].lower() == tool.lower() and e["version"] == version)]
    write_json(settings.results_dir / "manual.json", kept)
    return len(kept) != len(entries)
