"""Command-line interface: `python -m blindspot <command>`."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from .audit.libraries import LIBRARIES
from .audit.manual import OUTCOMES, ManualResultError, record_manual, save_evidence
from .audit.matrix import run_audit
from .census import run_census
from .config import load_settings
from .export import ExportError, export_static
from .fixtures import DEFAULT_CONTROL, DEFAULT_TARGET, build_fixtures
from .http import FetchError
from .ingest import DataError, fetch_gp_active, fetch_satcat
from .passcheck import PassCheckError, Station, check_pass_for_catalog_number
from .pinscan import PinScanError, run_pinscan
from .reference import PropagationError
from .scorecard import run_scorecard
from .sky import run_sky

VERDICT_MARK = {"sees": "SEES ", "partial": "PART ", "blind": "BLIND", "harness_error": "ERROR"}


def _print(message: str) -> None:
    print(message, flush=True)


def cmd_fetch(args, settings) -> int:
    for label, fetcher in (("SATCAT", fetch_satcat), ("GP active", fetch_gp_active)):
        result = fetcher(settings, force=args.force)
        state = "cached" if result.from_cache else "downloaded"
        _print(f"{label:10s} {state}{' (STALE: download failed)' if result.stale else ''} -> {result.path}")
    return 0


def cmd_census(args, settings) -> int:
    if not args.no_fetch:
        cmd_fetch(argparse.Namespace(force=False), settings)
    r = run_census(settings)
    sky = run_sky(settings)
    _print("")
    _print(f"  {r['days_since_headline']} days after the headline ({r['headline_date']})")
    _print(f"  {r['blind_in_orbit']:,} objects in orbit have six-digit numbers: absent from CelesTrak's TLE feeds "
           f"and misread by parsers without Alpha-5 support ({r['blind_share_pct']}% of tracked objects)")
    _print(f"  {r['active_payloads_blind']:,} of {r['active_payloads_total']:,} active payloads are six-digit")
    _print(f"  ~{r['assigned_per_week']} new six-digit numbers assigned per week "
           f"(highest so far: {r['highest_catalog_number']})")
    _print(f"  By type: {', '.join(f'{k}: {v}' for k, v in r['blind_by_type'].items())}")
    _print(f"  Sky map: {sky['counts']['six_digit_shown']:,} six-digit and "
           f"{sky['counts']['five_digit_shown']:,} five-digit satellites (every active one)")
    return 0


def cmd_fixtures(args, settings) -> int:
    f = build_fixtures(settings, target=args.target, control=args.control)
    _print(f"Target  {f['target']['name']} ({f['target']['catalog_number']}), epoch {f['target']['epoch']}")
    _print(f"        {f['target']['tle'][0]}\n        {f['target']['tle'][1]}")
    _print(f"Control {f['control']['name']} ({f['control']['catalog_number']})")
    return 0


def cmd_audit(args, settings) -> int:
    if not settings.fixtures_path.exists() or args.rebuild_fixtures:
        cmd_fixtures(argparse.Namespace(target=args.target, control=DEFAULT_CONTROL), settings)
    versions = None
    if args.versions:
        if not args.library or len(args.library) != 1:
            _print("--versions requires exactly one --library")
            return 2
        versions = {args.library[0]: [v.strip() for v in args.versions.split(",") if v.strip()]}
    result = run_audit(settings, args.library, versions=versions, log=_print, save=not args.no_save)
    _print("")
    for run in result["runs"]:
        name = f"{run['display_name']} {run['version']}"
        if run["status"] != "ok":
            _print(f"  [SKIP ] {name:24s} {run['status']}: {run.get('error', '')[:90]}")
            continue
        res = run["result"]
        _print(f"  [{VERDICT_MARK[res['verdict']]}] {name:24s} alpha5={res['alpha5']:<11s} omm={res['omm']:<11s} "
               f"stale-warning={'yes' if res['stale_warning'] else 'no '}  {res['summary']}")
    return 0


def cmd_scorecard(args, settings) -> int:
    r = run_scorecard(settings, log=_print)
    _print("")
    _print(f"  {r['days_since_headline']} days after the headline: "
           + ", ".join(f"{v} {k.replace('_', ' ')}" for k, v in r["counts"].items()))
    for lib in r["libraries"]:
        line = f"  {lib['display_name']:14s} {lib['status']:22s}"
        if lib.get("first_passing_tested_version"):
            line += f" first OK tested: {lib['first_passing_tested_version']} ({lib.get('first_passing_release_date')})"
        if lib.get("fix_pr"):
            pr = lib["fix_pr"]
            line += f" PR #{pr['number']} merged {str(pr['merged_at'])[:10]}"
            line += f", released in {lib['fix_released_in']}" if lib.get("fix_released_in") else ", not in any release yet"
        if lib.get("silent_failure_versions"):
            line += f" | silent failures: {', '.join(lib['silent_failure_versions'])}"
        _print(line)
        for err in lib["errors"]:
            _print(f"      ! {err['message'] if isinstance(err, dict) else err}")
    return 0


def cmd_pinscan(args, settings) -> int:
    r = run_pinscan(settings, log=_print)
    _print("")
    for target in r["targets"]:
        _print(f"  {target['display_name']}: {target['repositories_pinned_below']} public repositories pin a version "
               f"before {target['first_good_version']} (scanned {target['files_scanned']} of "
               f"~{target['files_reported_by_github']} matching files)")
        for example in target["examples"][:5]:
            _print(f"      {example['repo']}  {example['file']}  ({example['pinned']})")
    _print(f"  Method: {r['method']}")
    return 0


def cmd_pass(args, settings) -> int:
    start = datetime.fromisoformat(args.start.replace("Z", "+00:00")) if args.start else None
    if start and start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    r = check_pass_for_catalog_number(settings, args.catnr,
                                      Station(args.lat, args.lon, args.alt, args.beam, args.min_el),
                                      start=start, search_hours=args.hours)
    if args.json:
        _print(json.dumps(r, indent=2))
        return 0
    sat = r["satellite"]
    _print(f"{sat['name']} ({sat['catalog_number']}), orbit data epoch {sat['epoch']}")
    if not r["found"]:
        _print(r["message"])
        return 0
    p = r["pass"]
    _print(f"Next pass: rise {p['rise']}, max {p['max_elevation_deg']}° at {p['culminate']}, set {p['set']}")
    _print(f"Data age at pass: {r['data_age_days']} days{'  (STALE)' if r['stale'] else ''}")
    if not r["model_valid"]:
        _print(r["model_message"])
        return 0
    _print(f"Position error: ~{r['position_error_km']['nominal']} km "
           f"(range {r['position_error_km']['low']}-{r['position_error_km']['high']} km)")
    _print(f"Pointing error at max elevation: ~{r['pointing_error_deg']['nominal']}° "
           f"(up to {r['pointing_error_deg']['high']}°) vs beamwidth {args.beam}° -> {r['verdict'].upper()}")
    _print(f"Timing error: ~{r['timing_error_s']['nominal']} s")
    return 0


def cmd_record_manual(args, settings) -> int:
    stale = {"yes": True, "no": False, "unknown": None}[args.stale_warning]
    evidence = args.evidence or ""
    if args.evidence_file:
        evidence = save_evidence(Path(args.evidence_file), args.tool, args.version)
        _print(f"Saved screenshot to docs/{evidence}")
    entry = record_manual(settings, {"tool": args.tool, "version": args.version, "alpha5": args.alpha5,
                                     "omm": args.omm, "stale_warning": stale,
                                     "evidence_url": evidence, "notes": args.notes or ""})
    _print(f"Recorded {entry['tool']} {entry['version']}: {entry['verdict']}")
    return 0


def cmd_serve(args, settings) -> int:
    import uvicorn
    from .server import create_app
    _print(f"Blindspot dashboard on http://{args.host}:{args.port}")
    uvicorn.run(create_app(settings), host=args.host, port=args.port, log_level="warning")
    return 0


def cmd_export(args, settings) -> int:
    path = export_static(settings, Path(args.output) if args.output else None)
    _print(f"Offline report written to {path}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="blindspot", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("fetch", help="Download (or re-use cached) CelesTrak SATCAT and GP data")
    p.add_argument("--force", action="store_true", help="Ignore the cache window (use sparingly)")
    p.set_defaults(func=cmd_fetch)

    p = sub.add_parser("census", help="Feature 1: count objects invisible to TLE-only software")
    p.add_argument("--no-fetch", action="store_true", help="Use cached data only")
    p.set_defaults(func=cmd_census)

    p = sub.add_parser("fixtures", help="Build audit fixtures from real orbit data")
    p.add_argument("--target", type=int, default=DEFAULT_TARGET)
    p.add_argument("--control", type=int, default=DEFAULT_CONTROL)
    p.set_defaults(func=cmd_fixtures)

    p = sub.add_parser("audit", help="Feature 2: test libraries across versions")
    p.add_argument("--library", action="append", choices=[lib.key for lib in LIBRARIES if lib.ecosystem != "manual"])
    p.add_argument("--versions", help="Comma-separated versions (with exactly one --library)")
    p.add_argument("--target", type=int, default=DEFAULT_TARGET)
    p.add_argument("--rebuild-fixtures", action="store_true")
    p.add_argument("--no-save", action="store_true", help="Print results without overwriting saved audit results")
    p.set_defaults(func=cmd_audit)

    p = sub.add_parser("scorecard", help="Feature 3: 'After the headlines' scorecard (GitHub, PyPI, npm)")
    p.set_defaults(func=cmd_scorecard)

    p = sub.add_parser("pass", help="Feature 4: next pass with honest pointing error")
    p.add_argument("--catnr", type=int, default=DEFAULT_TARGET)
    p.add_argument("--lat", type=float, required=True)
    p.add_argument("--lon", type=float, required=True)
    p.add_argument("--alt", type=float, default=0.0, help="Station altitude in metres")
    p.add_argument("--beam", type=float, default=30.0, help="Antenna half-power beamwidth in degrees")
    p.add_argument("--min-el", type=float, default=10.0)
    p.add_argument("--hours", type=float, default=24.0)
    p.add_argument("--start", help="ISO-8601 UTC start (default: now)")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_pass)

    p = sub.add_parser("pinscan", help="Count public GitHub projects pinning versions that misread six-digit IDs "
                                       "(needs GITHUB_TOKEN)")
    p.set_defaults(func=cmd_pinscan)

    p = sub.add_parser("record-manual", help="Record a hand-tested result (e.g. Gpredict)")
    p.add_argument("--tool", required=True)
    p.add_argument("--version", required=True)
    p.add_argument("--alpha5", required=True, choices=OUTCOMES)
    p.add_argument("--omm", default="not_tested", choices=OUTCOMES)
    p.add_argument("--stale-warning", default="unknown", choices=("yes", "no", "unknown"))
    evidence = p.add_mutually_exclusive_group()
    evidence.add_argument("--evidence", help="URL to a screenshot, issue or commit")
    evidence.add_argument("--evidence-file", help="Path to a screenshot; copied into docs/evidence/")
    p.add_argument("--notes")
    p.set_defaults(func=cmd_record_manual)

    p = sub.add_parser("serve", help="Run the dashboard")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8000)
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser("export", help="Write a self-contained offline report (docs/index.html)")
    p.add_argument("--output")
    p.set_defaults(func=cmd_export)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    settings = load_settings()
    settings.ensure_dirs()
    try:
        return args.func(args, settings)
    except (FetchError, DataError, PassCheckError, PropagationError, ManualResultError, ExportError,
            PinScanError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("interrupted", file=sys.stderr)
        return 130
