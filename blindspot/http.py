"""HTTP access with an on-disk cache that enforces polite re-fetch intervals.

CelesTrak blocks clients that download the same data too often, so every
download is cached and re-used until it is older than BLINDSPOT_CACHE_HOURS.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from .config import Settings
from .store import read_json, write_json


class FetchError(RuntimeError):
    """A download failed and no cached copy was available."""


class NoDataError(FetchError):
    """The server answered, but with 'no data' instead of the expected JSON (e.g. unknown catalog number)."""


@dataclass(frozen=True)
class CachedFile:
    path: Path
    url: str
    fetched_at: datetime
    from_cache: bool
    stale: bool

    def as_dict(self) -> dict[str, Any]:
        return {
            "file": self.path.name,
            "url": self.url,
            "fetched_at": self.fetched_at.isoformat(timespec="seconds"),
            "from_cache": self.from_cache,
            "stale": self.stale,
        }


def _meta_path(path: Path) -> Path:
    return path.with_name(path.name + ".meta.json")


def cache_info(path: Path) -> dict[str, Any] | None:
    """Download metadata plus `stale`: True when the latest download attempt failed and an older copy is in use."""
    meta = read_json(_meta_path(path))
    if meta is None or not path.exists():
        return None
    failed = meta.get("last_failed_at")
    return {**meta, "stale": bool(failed and failed > meta.get("fetched_at", ""))}


def fetch_cached(settings: Settings, url: str, filename: str, *, force: bool = False,
                 validate_json: bool = False) -> CachedFile:
    """Return a cached copy of `url`, downloading only when the cache is missing or expired.

    If a download fails but an older cached copy exists, the old copy is returned and
    marked stale, so the dashboard and demo keep working offline.
    """
    settings.ensure_dirs()
    path = settings.raw_dir / filename
    meta_path = _meta_path(path)
    meta = read_json(meta_path)
    now = datetime.now(timezone.utc)

    if meta and path.exists() and not force:
        fetched_at = datetime.fromisoformat(meta["fetched_at"])
        if now - fetched_at < timedelta(hours=settings.cache_hours):
            return CachedFile(path, url, fetched_at, from_cache=True, stale=False)

    try:
        with httpx.Client(timeout=settings.http_timeout_s, follow_redirects=True,
                          headers={"User-Agent": settings.user_agent}) as client:
            response = client.get(url)
        if response.status_code == 404 and validate_json:
            # CelesTrak answers an unknown catalog number with 404 and the text "No GP data found".
            raise NoDataError(f"{url} returned HTTP 404: {response.text[:200]!r}")
        if response.status_code != 200:
            raise FetchError(f"{url} returned HTTP {response.status_code}: {response.text[:200]!r}")
        body = response.content
        if not body.strip():
            raise FetchError(f"{url} returned an empty body")
        if validate_json:
            try:
                parsed = json.loads(body)
            except json.JSONDecodeError as exc:
                # CelesTrak answers some invalid queries with plain text such as "No GP data found".
                raise NoDataError(f"{url} did not return JSON: {body[:200]!r}") from exc
            if not isinstance(parsed, list):
                raise FetchError(f"{url} returned JSON that is not a list")
    except (httpx.HTTPError, FetchError) as exc:
        if meta and path.exists():
            fetched_at = datetime.fromisoformat(meta["fetched_at"])
            # Remember the failure so the dashboard can say the data is an older fallback copy.
            write_json(meta_path, {**meta, "last_failed_at": now.isoformat(timespec="seconds"),
                                   "last_error": str(exc)[:300]})
            return CachedFile(path, url, fetched_at, from_cache=True, stale=True)
        if isinstance(exc, FetchError):
            raise
        raise FetchError(f"Could not download {url}: {exc}") from exc

    path.write_bytes(body)
    write_json(meta_path, {"url": url, "fetched_at": now.isoformat(timespec="seconds"), "bytes": len(body)})
    return CachedFile(path, url, now, from_cache=False, stale=False)


def get_json(settings: Settings, url: str, *, headers: dict[str, str] | None = None,
             params: dict[str, Any] | None = None) -> Any:
    """Uncached JSON GET used for small API calls (GitHub, npm, PyPI)."""
    merged = {"User-Agent": settings.user_agent, "Accept": "application/json"}
    if headers:
        merged.update(headers)
    try:
        with httpx.Client(timeout=settings.http_timeout_s, follow_redirects=True, headers=merged) as client:
            response = client.get(url, params=params)
    except httpx.HTTPError as exc:
        raise FetchError(f"Could not reach {url}: {exc}") from exc
    if response.status_code == 404:
        raise FetchError(f"{url} not found (404)")
    if response.status_code == 403 and "rate limit" in response.text.lower():
        raise FetchError(f"Rate-limited by {url}. Set GITHUB_TOKEN to raise the GitHub limit.")
    if response.status_code != 200:
        raise FetchError(f"{url} returned HTTP {response.status_code}")
    try:
        return response.json()
    except ValueError as exc:
        raise FetchError(f"{url} did not return JSON") from exc
