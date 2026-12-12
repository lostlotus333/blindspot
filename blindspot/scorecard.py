"""Feature 3: the "After the headlines" scorecard.

For each library, combine the audit result with public release history, related issues and pull
requests on GitHub, and download counts to answer: fixed before the headline, fixed after it,
fix still waiting, or never started?
"""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Callable

from .audit.libraries import LIBRARIES, Library
from .audit.manual import load_manual
from .audit.matrix import load_audit
from .config import HEADLINE_DATE, Settings
from .http import FetchError, get_json
from .store import iso_now, read_json, write_json

SEARCH_TERMS = 'alpha5 OR alpha-5 OR OMM OR "six-digit" OR "6-digit"'
FIX_TITLE_PATTERN = re.compile(r"alpha[\s_-]?5|six[\s-]?digit|6[\s-]?digit", re.IGNORECASE)
# GitHub's search matches loosely (e.g. "six digit microseconds" for "six-digit"), so each result is kept
# only if its title or body is about catalog numbers, or its title is about OMM input.
RELEVANT_TEXT_PATTERN = re.compile(
    r"alpha[\s_-]?5|catalog(?:ue)?[\s_-]?numbers?|norad[\s_-]?(?:cat|id|number)|\bsatnum\b|"
    r"(?:six|6)[\s-]?digit\s+(?:catalog|norad|satellite|number|id)", re.IGNORECASE)
OMM_TITLE_PATTERN = re.compile(r"\bOMM\b", re.IGNORECASE)
Log = Callable[[str], None]


def version_key(version: str) -> tuple:
    parts = []
    for piece in re.split(r"[.\-+]", version):
        parts.append((0, int(piece), "") if piece.isdigit() else (1, 0, piece))
    return tuple(parts)


def _parse_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).date()
    except ValueError:
        return None


def _github_headers(settings: Settings) -> dict[str, str]:
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    if settings.github_token:
        headers["Authorization"] = f"Bearer {settings.github_token}"
    return headers


def fetch_release_dates(settings: Settings, library: Library) -> dict[str, str]:
    if library.ecosystem == "pypi":
        data = get_json(settings, f"https://pypi.org/pypi/{library.package}/json")
        dates = {}
        for version, files in (data.get("releases") or {}).items():
            uploads = [f.get("upload_time_iso_8601") for f in files if f.get("upload_time_iso_8601")]
            if uploads:
                dates[version] = min(uploads)
        return dates
    if library.ecosystem == "npm":
        data = get_json(settings, f"https://registry.npmjs.org/{library.package}")
        return {v: t for v, t in (data.get("time") or {}).items() if v not in ("created", "modified")}
    data = get_json(settings, f"https://api.github.com/repos/{library.repo}/releases",
                    headers=_github_headers(settings), params={"per_page": 100})
    return {str(r.get("tag_name", "")).lstrip("v"): r.get("published_at") for r in data if r.get("published_at")}


def fetch_reach(settings: Settings, library: Library) -> dict[str, Any]:
    reach: dict[str, Any] = {}
    try:
        repo = get_json(settings, f"https://api.github.com/repos/{library.repo}", headers=_github_headers(settings))
        reach.update(stars=repo.get("stargazers_count"), forks=repo.get("forks_count"),
                     last_push=repo.get("pushed_at"), repo_url=repo.get("html_url"))
    except FetchError as exc:
        reach["github_error"] = str(exc)
    try:
        if library.ecosystem == "pypi":
            data = get_json(settings, f"https://pypistats.org/api/packages/{library.package}/recent")
            reach["downloads_last_week"] = (data.get("data") or {}).get("last_week")
            reach["downloads_source"] = "pypistats.org"
        elif library.ecosystem == "npm":
            data = get_json(settings, f"https://api.npmjs.org/downloads/point/last-week/{library.package}")
            reach["downloads_last_week"] = data.get("downloads")
            reach["downloads_source"] = "npmjs.org"
    except FetchError as exc:
        reach["downloads_error"] = str(exc)
    return reach


def fetch_related_work(settings: Settings, library: Library) -> list[dict[str, Any]]:
    data = get_json(settings, "https://api.github.com/search/issues", headers=_github_headers(settings),
                    params={"q": f"repo:{library.repo} {SEARCH_TERMS}", "sort": "updated", "per_page": 20})
    items = []
    for item in data.get("items", []):
        if not is_relevant(item.get("title") or "", item.get("body") or ""):
            continue
        pull = item.get("pull_request")
        merged_at = pull.get("merged_at") if pull else None
        if pull:
            state = "merged" if merged_at else item.get("state")
        else:
            state = item.get("state")
        items.append({
            "kind": "pr" if pull else "issue", "number": item.get("number"), "title": item.get("title"),
            "state": state, "url": item.get("html_url"), "created_at": item.get("created_at"),
            "closed_at": item.get("closed_at"), "merged_at": merged_at,
        })
    return items


def is_relevant(title: str, body: str) -> bool:
    return bool(RELEVANT_TEXT_PATTERN.search(f"{title}\n{body}") or OMM_TITLE_PATTERN.search(title))


def find_merged_fix(related: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The earliest merged pull request whose title says it adds six-digit / Alpha-5 support."""
    fixes = [item for item in related
             if item.get("kind") == "pr" and item.get("state") == "merged" and item.get("merged_at")
             and FIX_TITLE_PATTERN.search(item.get("title") or "")]
    return min(fixes, key=lambda item: item["merged_at"]) if fixes else None


def decide_status(runs: list[dict[str, Any]], manual: list[dict[str, Any]], related: list[dict[str, Any]],
                  release_dates: dict[str, str]) -> dict[str, Any]:
    ok_runs = sorted((r for r in runs if r.get("status") == "ok"), key=lambda r: version_key(r["version"]))
    passing = [r for r in ok_runs if r["result"]["verdict"] == "sees"]
    partial = [r for r in ok_runs if r["result"]["verdict"] == "partial"]
    open_prs = [i for i in related if i["kind"] == "pr" and i["state"] == "open"]
    tested = [r["version"] for r in ok_runs]

    if passing:
        first = passing[0]["version"]
        released = _parse_date(release_dates.get(first))
        if released is None:
            status = "fixed"
        else:
            status = "fixed_before_headline" if released < HEADLINE_DATE else "fixed_after_headline"
        blind_versions = [r["version"] for r in ok_runs if r["result"]["verdict"] != "sees"]
        silent_versions = [r["version"] for r in ok_runs if r["result"].get("silent_failure")]
        alpha5_ok = [r["version"] for r in ok_runs if r["result"]["alpha5"] == "pass"]
        alpha5_date = _parse_date(release_dates.get(alpha5_ok[0])) if alpha5_ok else None
        return {"status": status, "first_passing_tested_version": first,
                "first_passing_release_date": released.isoformat() if released else None,
                "first_alpha5_tested_version": alpha5_ok[0] if alpha5_ok else None,
                "first_alpha5_release_date": alpha5_date.isoformat() if alpha5_date else None,
                "blind_tested_versions": blind_versions, "silent_failure_versions": silent_versions,
                "tested_versions": tested}
    if partial:
        return {"status": "partial", "tested_versions": tested, "open_prs": len(open_prs)}
    manual_sees = [m for m in manual if m["verdict"] == "sees"]
    if manual_sees:
        return {"status": "fixed", "tested_versions": [m["version"] for m in manual], "source": "manual"}
    merged_fix = find_merged_fix(related)
    if merged_fix:
        merged_on = _parse_date(merged_fix["merged_at"])
        released_after = sorted(
            ((v, d) for v, d in ((v, _parse_date(t)) for v, t in release_dates.items())
             if d is not None and merged_on is not None and d >= merged_on),
            key=lambda item: item[1])
        first_release = released_after[0] if released_after else None
        return {"status": "fix_released" if first_release else "fix_merged",
                "fix_pr": {key: merged_fix.get(key) for key in ("number", "title", "url", "merged_at")},
                "fix_released_in": first_release[0] if first_release else None,
                "fix_release_date": first_release[1].isoformat() if first_release else None,
                "tested_versions": tested or [m["version"] for m in manual]}
    if open_prs:
        return {"status": "fix_pending", "open_prs": len(open_prs),
                "tested_versions": tested or [m["version"] for m in manual]}
    if ok_runs or manual:
        return {"status": "not_started", "tested_versions": tested or [m["version"] for m in manual]}
    return {"status": "unknown", "tested_versions": []}


def run_scorecard(settings: Settings, log: Log = lambda _m: None) -> dict[str, Any]:
    audit = load_audit(settings) or {"runs": []}
    manual = load_manual(settings)
    entries = []
    for library in LIBRARIES:
        log(f"Scoring {library.display_name}…")
        errors: list[str] = []
        try:
            release_dates = fetch_release_dates(settings, library)
        except FetchError as exc:
            release_dates, errors = {}, errors + [f"releases: {exc}"]
        try:
            related = fetch_related_work(settings, library)
        except FetchError as exc:
            related, errors = [], errors + [f"issues/PRs: {exc}"]
        reach = fetch_reach(settings, library)
        runs = [r for r in audit["runs"] if r.get("library") == library.key]
        lib_manual = [m for m in manual if m["tool"].lower() in (library.key, library.display_name.lower())]
        decision = decide_status(runs, lib_manual, related, release_dates)
        latest = max(release_dates, key=version_key) if release_dates else None
        latest_date = _parse_date(release_dates.get(latest)) if latest else None
        entries.append({
            "library": library.key, "display_name": library.display_name, "ecosystem": library.ecosystem,
            "repo": library.repo, "notes": library.notes, **decision,
            "latest_release": latest,
            "latest_release_date": latest_date.isoformat() if latest_date else None,
            "related_work": related, "reach": reach, "errors": errors,
        })

    counts: dict[str, int] = {}
    for entry in entries:
        counts[entry["status"]] = counts.get(entry["status"], 0) + 1
    result = {
        "generated_at": iso_now(), "headline_date": HEADLINE_DATE.isoformat(),
        "days_since_headline": (date.today() - HEADLINE_DATE).days,
        "counts": counts, "libraries": entries,
    }
    write_json(settings.results_dir / "scorecard.json", result)
    return result


def load_scorecard(settings: Settings) -> dict[str, Any] | None:
    return read_json(settings.results_dir / "scorecard.json")
