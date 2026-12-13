"""Manually recorded audit results for tools that cannot be probed automatically (e.g. Gpredict)."""

from __future__ import annotations

import re
import shutil
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from ..config import PROJECT_ROOT, Settings
from ..store import iso_now, read_json, write_json

OUTCOMES = ("pass", "raw_id", "crash", "wrong_id", "bad_orbit", "unsupported", "not_tested")
EVIDENCE_DIR = "evidence"  # under docs/, so the offline report and GitHub Pages can show the screenshot
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".gif")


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
    if evidence and not _is_local_evidence(evidence):
        parsed = urlparse(evidence)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ManualResultError("evidence_url must be an http(s) URL or a screenshot saved with --evidence-file")
    stale = entry.get("stale_warning")
    if stale not in (True, False, None):
        raise ManualResultError("stale_warning must be true, false or null")
    return {
        "tool": tool, "version": version, "alpha5": alpha5, "omm": omm, "stale_warning": stale,
        "evidence_url": evidence, "notes": str(entry.get("notes", "")).strip()[:500],
        "verdict": ("sees" if alpha5 == "pass" else "partial" if "pass" in (alpha5, omm) or alpha5 == "raw_id"
                    else "blind"),
        "recorded_at": iso_now(),
    }


def _is_local_evidence(value: str) -> bool:
    name = value.removeprefix(f"{EVIDENCE_DIR}/")
    return (value.startswith(f"{EVIDENCE_DIR}/") and "/" not in name and ".." not in name
            and Path(name).suffix.lower() in IMAGE_SUFFIXES)


def save_evidence(source: Path, tool: str, version: str) -> str:
    """Copy a screenshot into docs/evidence/ and return the relative path to record."""
    source = Path(source)
    if not source.is_file():
        raise ManualResultError(f"evidence file not found: {source}")
    suffix = source.suffix.lower()
    if suffix not in IMAGE_SUFFIXES:
        raise ManualResultError(f"evidence file must be an image ({', '.join(IMAGE_SUFFIXES)})")
    slug = re.sub(r"[^a-z0-9.]+", "-", f"{tool}-{version}".lower()).strip("-")
    target_dir = PROJECT_ROOT / "docs" / EVIDENCE_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target_dir / f"{slug}{suffix}")
    return f"{EVIDENCE_DIR}/{slug}{suffix}"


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
