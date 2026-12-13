"""FastAPI app: JSON API + the dashboard UI."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__
from .audit.libraries import LIBRARIES
from .audit.manual import ManualResultError, delete_manual, load_manual, record_manual
from .audit.matrix import load_audit, run_audit
from .census import data_sources, load_census, run_census
from .config import HEADLINE_DATE, PROJECT_ROOT, Settings, load_settings
from .fixtures import build_fixtures
from .http import FetchError, cache_info
from .ingest import GP_ACTIVE_FILE, SATCAT_FILE, DataError, fetch_gp_active, fetch_satcat
from .jobs import JobManager
from .passcheck import PassCheckError, Station, check_pass_for_catalog_number
from .pinscan import load_pinscan, run_pinscan
from .reference import PropagationError
from .scorecard import load_scorecard, run_scorecard
from .sky import load_sky, run_sky

WEB_DIR = PROJECT_ROOT / "web"


class ManualEntry(BaseModel):
    tool: str = Field(min_length=1, max_length=80)
    version: str = Field(min_length=1, max_length=40)
    alpha5: str
    omm: str = "not_tested"
    stale_warning: bool | None = None
    evidence_url: str = ""
    notes: str = ""


class AuditRequest(BaseModel):
    libraries: list[str] | None = None
    target: int = Field(default=100_000, ge=100_000, le=339_999)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    settings.ensure_dirs()
    jobs = JobManager()
    app = FastAPI(title="Blindspot", version=__version__)

    @app.middleware("http")
    async def read_only_guard(request: Request, call_next):
        # Actions that download data or install packages are refused on a read-only (e.g. hosted) server.
        if settings.read_only and request.method in ("POST", "PUT", "PATCH", "DELETE"):
            return JSONResponse({"detail": "This server is read-only (BLINDSPOT_READ_ONLY=1)."}, status_code=403)
        response = await call_next(request)
        if not request.url.path.startswith("/api/"):
            # Revalidate the page, CSS and JS on every load so an update is never hidden by the browser cache.
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.get("/api/status")
    def status() -> dict[str, Any]:
        return {
            "version": __version__,
            "headline_date": HEADLINE_DATE.isoformat(),
            "days_since_headline": (datetime.now(timezone.utc).date() - HEADLINE_DATE).days,
            "data": {
                "satcat": cache_info(settings.raw_dir / SATCAT_FILE),
                "gp_active": cache_info(settings.raw_dir / GP_ACTIVE_FILE),
            },
            "data_sources": data_sources(settings),
            "results": {name: (settings.results_dir / f"{name}.json").exists()
                        for name in ("census", "audit", "scorecard", "sky", "pinscan")},
            "github_token": bool(settings.github_token),
            "read_only": settings.read_only,
        }

    @app.get("/api/census")
    def get_census() -> dict[str, Any]:
        result = load_census(settings)
        if result is None:
            raise HTTPException(404, "No census yet. Click 'Refresh data' or run `python -m blindspot census`.")
        return result

    @app.post("/api/census/refresh")
    def refresh_census(force: bool = False) -> dict[str, Any]:
        def task(log):
            log("Downloading SATCAT (cached for a few hours to respect CelesTrak's usage policy)…")
            satcat = fetch_satcat(settings, force=force)
            log(f"SATCAT {'from cache' if satcat.from_cache else 'downloaded'}"
                f"{' (stale copy: download failed)' if satcat.stale else ''}")
            log("Downloading active-satellite orbit data (OMM JSON)…")
            gp = fetch_gp_active(settings, force=force)
            log(f"GP data {'from cache' if gp.from_cache else 'downloaded'}")
            result = run_census(settings)
            log(f"Census complete: {result['blind_in_orbit']} objects invisible to TLE-only software")
            sky = run_sky(settings)
            log(f"Sky map updated: {sky['counts']['six_digit_shown']} six-digit satellites")
        return jobs.start("census", task)

    @app.get("/api/sky")
    def get_sky() -> dict[str, Any]:
        result = load_sky(settings, load_audit(settings))
        if result is None:
            raise HTTPException(404, "No sky map yet. Click 'Refresh data' or run `python -m blindspot census`.")
        return result

    @app.get("/api/audit")
    def get_audit() -> dict[str, Any]:
        result = load_audit(settings)
        if result is None:
            raise HTTPException(404, "No audit yet. Click 'Run audit' or run `python -m blindspot audit`.")
        result["manual"] = load_manual(settings)
        result["libraries"] = [lib.__dict__ for lib in LIBRARIES]
        return result

    @app.post("/api/audit/run")
    def start_audit(request: AuditRequest) -> dict[str, Any]:
        known = {lib.key for lib in LIBRARIES}
        unknown = [key for key in (request.libraries or []) if key not in known]
        if unknown:
            raise HTTPException(422, f"Unknown libraries: {', '.join(unknown)}")

        def task(log):
            log(f"Building fixtures for catalog number {request.target}…")
            fixtures = build_fixtures(settings, target=request.target)
            log(f"Target: {fixtures['target']['name']} ({fixtures['target']['catalog_number']}), "
                f"Alpha-5 ID {fixtures['target']['tle'][0][2:7]}")
            run_audit(settings, request.libraries, log=log, progress=log.progress)
            log("Audit complete")
        return jobs.start("audit", task)

    @app.get("/api/pinscan")
    def get_pinscan() -> dict[str, Any]:
        result = load_pinscan(settings)
        if result is None:
            raise HTTPException(404, "No pin scan yet. Set GITHUB_TOKEN and run `python -m blindspot pinscan`.")
        return result

    @app.post("/api/pinscan/run")
    def start_pinscan() -> dict[str, Any]:
        if not settings.github_token:
            raise HTTPException(422, "The pin scan needs GitHub code search, which requires GITHUB_TOKEN.")
        return jobs.start("pinscan", lambda log: run_pinscan(settings, log=log))

    @app.get("/api/manual")
    def list_manual() -> list[dict[str, Any]]:
        return load_manual(settings)

    @app.post("/api/manual", status_code=201)
    def add_manual(entry: ManualEntry) -> dict[str, Any]:
        try:
            return record_manual(settings, entry.model_dump())
        except ManualResultError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.delete("/api/manual")
    def remove_manual(tool: str, version: str) -> dict[str, Any]:
        if not delete_manual(settings, tool, version):
            raise HTTPException(404, "No such manual result")
        return {"deleted": True}

    @app.get("/api/scorecard")
    def get_scorecard() -> dict[str, Any]:
        result = load_scorecard(settings)
        if result is None:
            raise HTTPException(404, "No scorecard yet. Click 'Refresh scorecard' or run `python -m blindspot scorecard`.")
        return result

    @app.post("/api/scorecard/refresh")
    def refresh_scorecard() -> dict[str, Any]:
        return jobs.start("scorecard", lambda log: run_scorecard(settings, log=log))

    @app.get("/api/jobs/{job_id}")
    def get_job(job_id: str) -> dict[str, Any]:
        job = jobs.get(job_id)
        if job is None:
            raise HTTPException(404, "Unknown job (the server may have restarted)")
        return job

    @app.get("/api/pass")
    def pass_check(
        catnr: int = Query(..., ge=1, le=999_999_999),
        lat: float = Query(..., ge=-90, le=90),
        lon: float = Query(..., ge=-180, le=180),
        alt: float = Query(0.0, ge=-500, le=9000),
        beam: float = Query(30.0, ge=0.1, le=180),
        min_el: float = Query(10.0, ge=0, lt=90),
        hours: float = Query(24.0, ge=1, le=240),
        start: str | None = Query(None, description="ISO-8601 UTC start time; defaults to now"),
    ) -> dict[str, Any]:
        start_dt = None
        if start:
            try:
                start_dt = datetime.fromisoformat(start.replace("Z", "+00:00"))
            except ValueError as exc:
                raise HTTPException(422, "start must be an ISO-8601 date-time") from exc
            if start_dt.tzinfo is None:
                start_dt = start_dt.replace(tzinfo=timezone.utc)
        try:
            return check_pass_for_catalog_number(
                settings, catnr, Station(lat, lon, alt, beam, min_el), start=start_dt, search_hours=hours)
        except PassCheckError as exc:
            raise HTTPException(422, str(exc)) from exc
        except DataError as exc:
            raise HTTPException(404, str(exc)) from exc
        except FetchError as exc:
            raise HTTPException(503, f"Couldn't reach CelesTrak to look up #{catnr}. "
                                     "Check the internet connection and try again.") from exc
        except FetchError as exc:
            raise HTTPException(502, str(exc)) from exc
        except PropagationError as exc:
            raise HTTPException(422, f"Orbit data could not be propagated: {exc}") from exc

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(WEB_DIR / "index.html")

    app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")
    evidence_dir = PROJECT_ROOT / "docs" / "evidence"
    evidence_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/evidence", StaticFiles(directory=evidence_dir), name="evidence")
    return app
