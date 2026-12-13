"""Pin scan: public projects that still pin library versions known to mishandle six-digit satellites.

Uses GitHub code search (needs GITHUB_TOKEN; GitHub does not allow anonymous code search). GitHub
returns at most 1,000 files per query and the search is approximate, so the result is reported as
"in the files GitHub returned", together with how many files it said match, never as a census of
all software.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass
from typing import Any, Callable

from .config import Settings
from .http import FetchError, get_json
from .store import iso_now, read_json, write_json

PINSCAN_FILE = "pinscan.json"
MAX_PAGES = 5            # 5 x 100 files per query keeps a run to a few minutes
REQUEST_GAP_S = 6.5      # GitHub allows 10 code-search requests a minute
Log = Callable[[str], None]


class PinScanError(RuntimeError):
    pass


@dataclass(frozen=True)
class PinTarget:
    library: str
    display_name: str
    query: str
    pattern: re.Pattern
    first_good: str
    consequence: str


TARGETS: tuple[PinTarget, ...] = (
    PinTarget(
        library="sgp4", display_name="python-sgp4", query='"sgp4==" filename:requirements.txt',
        pattern=re.compile(r"(?im)^\s*sgp4\s*==\s*([0-9][0-9A-Za-z.]*)"),
        first_good="2.14",
        consequence=("versions before 2.14 have no Alpha-5 support; in our audit 2.12 and 2.13 report a six-digit "
                     "satellite as catalog number 0, with no error"),
    ),
    PinTarget(
        library="satellite.js", display_name="satellite.js", query='"satellite.js" filename:package.json',
        pattern=re.compile(r'"satellite\.js"\s*:\s*"([^"]+)"'),
        first_good="6.0.0",
        consequence=("versions before 6.0 cannot read OMM, so six-digit satellites load only from Alpha-5 TLEs, "
                     "and their catalog number stays as text such as 'A0000'"),
    ),
)


def _parts(version: str) -> tuple[int, ...]:
    numbers = [int(p) for p in re.findall(r"\d+", version)[:3]]
    return tuple(numbers + [0] * (3 - len(numbers)))


def max_allowed(spec: str) -> tuple[int, ...] | None:
    """Exclusive upper bound a version spec allows, for the forms that pin (exact, ^, ~, x-ranges).

    Returns None for open-ended specs such as '>=4', '*' or 'latest', which can resolve to a fixed release.
    """
    text = spec.strip().lstrip("v=")
    if not text or text in ("*", "latest", "x"):
        return None
    if re.search(r"[<>|]|\s-\s", text):
        return None
    if text.startswith("^"):
        major, minor, patch = _parts(text[1:])
        if major > 0:
            return (major + 1, 0, 0)
        return (0, minor + 1, 0) if minor > 0 else (0, 0, patch + 1)
    if text.startswith("~"):
        major, minor, _ = _parts(text[1:])
        return (major, minor + 1, 0)
    pieces = text.split(".")
    if any(p in ("x", "X", "*") for p in pieces):
        fixed = [int(p) for p in pieces if p.isdigit()]
        if not fixed:
            return None
        bound = fixed[:-1] + [fixed[-1] + 1]
        return tuple(bound + [0] * (3 - len(bound)))
    if re.fullmatch(r"\d+(\.\d+){0,2}([.\-+][0-9A-Za-z.]+)?", text):
        major, minor, patch = _parts(text)
        return (major, minor, patch + 1)
    return None


def pins_below(spec: str, first_good: str) -> bool:
    """True if every version the spec allows is older than `first_good`."""
    bound = max_allowed(spec)
    return bound is not None and bound <= _parts(first_good)


def scan_items(target: PinTarget, items: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Repositories (not forks) whose matched file pins the target below its first good version."""
    found: dict[str, dict[str, Any]] = {}
    for item in items:
        repo = item.get("repository") or {}
        if repo.get("fork"):
            continue
        fragments = " \n".join(m.get("fragment", "") for m in item.get("text_matches") or [])
        for spec in target.pattern.findall(fragments):
            if pins_below(spec, target.first_good):
                name = repo.get("full_name") or ""
                if name and name not in found:
                    found[name] = {"repo": name, "file": item.get("path"), "url": item.get("html_url"),
                                   "pinned": spec.strip()}
                break
    return found


def run_pinscan(settings: Settings, log: Log = lambda _m: None, fetch: Callable[..., Any] = get_json,
                sleep: Callable[[float], None] = time.sleep, max_pages: int = MAX_PAGES) -> dict[str, Any]:
    if not settings.github_token:
        raise PinScanError("The pin scan uses GitHub code search, which needs a token. "
                           "Set GITHUB_TOKEN (no scopes needed) and run it again.")
    headers = {"Accept": "application/vnd.github.text-match+json", "X-GitHub-Api-Version": "2022-11-28",
               "Authorization": f"Bearer {settings.github_token}"}
    results = []
    first_request = True
    for target in TARGETS:
        log(f"Searching GitHub for {target.display_name} pins ({target.query})…")
        repos: dict[str, dict[str, Any]] = {}
        scanned, total = 0, None
        for page in range(1, max_pages + 1):
            if not first_request:
                sleep(REQUEST_GAP_S)
            first_request = False
            try:
                data = fetch(settings, "https://api.github.com/search/code", headers=headers,
                             params={"q": target.query, "per_page": 100, "page": page})
            except FetchError as exc:
                if scanned:
                    log(f"Stopped early: {exc}")
                    break
                raise PinScanError(f"GitHub code search failed: {exc}") from exc
            items = data.get("items") or []
            total = data.get("total_count", total)
            scanned += len(items)
            for name, hit in scan_items(target, items).items():
                repos.setdefault(name, hit)
            if len(items) < 100:
                break
        examples = sorted(repos.values(), key=lambda r: r["repo"].lower())
        log(f"{target.display_name}: {len(examples)} repositories pin a version before {target.first_good} "
            f"(in {scanned} files scanned)")
        results.append({
            "library": target.library, "display_name": target.display_name, "query": target.query,
            "first_good_version": target.first_good, "consequence": target.consequence,
            "files_reported_by_github": total, "files_scanned": scanned,
            "repositories_pinned_below": len(examples), "examples": examples[:12],
        })
    result = {"generated_at": iso_now(), "targets": results,
              "method": ("GitHub code search, first {pages} pages per query; forks excluded; a repository counts "
                         "once. GitHub search is approximate and capped, so this is a lower bound for the files "
                         "GitHub returned, not a count of all software.").format(pages=max_pages)}
    write_json(settings.results_dir / PINSCAN_FILE, result)
    return result


def load_pinscan(settings: Settings) -> dict[str, Any] | None:
    return read_json(settings.results_dir / PINSCAN_FILE)


__all__ = ["PinScanError", "TARGETS", "load_pinscan", "max_allowed", "pins_below", "run_pinscan", "scan_items"]
