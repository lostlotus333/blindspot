"""Export a self-contained, offline report page (docs/index.html) from the latest results.

The exported page is the same dashboard with its data embedded, so it opens from disk or
GitHub Pages without a server — the safest thing to show during judging.
"""

from __future__ import annotations

import json
from pathlib import Path

from .audit.libraries import LIBRARIES
from .audit.manual import load_manual
from .audit.matrix import load_audit
from .census import load_census
from .config import HEADLINE_DATE, PROJECT_ROOT, Settings
from .scorecard import load_scorecard
from .pinscan import load_pinscan
from .sky import load_sky
from .store import iso_now

# The default station preset in the dashboard (SatNOGS station 2550, rounded to 0.1°).
SAMPLE_STATION = (41.7, -111.8, 1382.0, 3.0, 10.0)  # 3° dish, as in the dashboard default

WEB_DIR = PROJECT_ROOT / "web"


class ExportError(RuntimeError):
    pass


def build_snapshot(settings: Settings) -> dict:
    census = load_census(settings)
    audit = load_audit(settings)
    sky = load_sky(settings, audit)
    if census is None and audit is None:
        raise ExportError("Nothing to export yet. Run `census` and/or `audit` first.")
    if audit is not None:
        audit["manual"] = load_manual(settings)
        audit["libraries"] = [lib.__dict__ for lib in LIBRARIES]
    return {"exported_at": iso_now(), "headline_date": HEADLINE_DATE.isoformat(),
            "census": census, "audit": audit, "scorecard": load_scorecard(settings), "sky": sky,
            "pinscan": load_pinscan(settings), "sample_pass": sample_pass(settings)}


def sample_pass(settings: Settings) -> dict | None:
    """A pointing check for #100000 over the default station, so the offline page can show the sky plot."""
    from .passcheck import PassCheckError, Station, check_pass_for_catalog_number
    from .ingest import DataError
    try:
        return check_pass_for_catalog_number(settings, 100_000, Station(*SAMPLE_STATION),
                                             search_hours=48.0, allow_fetch=False)
    except (PassCheckError, DataError, OSError, KeyError, ValueError):
        return None


def export_static(settings: Settings, output: Path | None = None) -> Path:
    output = output or PROJECT_ROOT / "docs" / "index.html"
    snapshot = build_snapshot(settings)
    html = (WEB_DIR / "index.html").read_text(encoding="utf-8")
    css = (WEB_DIR / "styles.css").read_text(encoding="utf-8")
    js = (WEB_DIR / "app.js").read_text(encoding="utf-8")
    data = json.dumps(snapshot, default=str).replace("</", "<\\/")  # never close the script tag early

    replacements = {
        '<link rel="stylesheet" href="/static/styles.css">': f"<style>\n{css}\n</style>",
        '<script src="/static/app.js" defer></script>':
            f"<script>window.BLINDSPOT_SNAPSHOT = {data};</script>\n<script>\n{js}\n</script>",
    }
    for needle, replacement in replacements.items():
        if needle not in html:
            raise ExportError(f"web/index.html no longer contains {needle!r}; update export.py")
        html = html.replace(needle, replacement)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(html, encoding="utf-8")
    return output
