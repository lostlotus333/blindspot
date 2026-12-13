import json
import subprocess
import sys
from datetime import datetime, timezone

import pytest

from blindspot.audit.matrix import PROBES_DIR, classify_check, classify_run
from blindspot.audit.manual import ManualResultError, load_manual, record_manual
from blindspot.fixtures import build_fixtures
from blindspot.passcheck import PassCheckError, Station, check_pass_for_catalog_number, pointing_verdict
from blindspot.scorecard import decide_status, find_merged_fix, is_relevant, version_key


def test_fixtures_contain_alpha5_target(settings):
    fixtures = build_fixtures(settings, allow_fetch=False)
    assert fixtures["target"]["tle"][0][2:7] == "A0000"
    assert fixtures["control"]["catalog_number"] == 25544


def test_probe_against_installed_sgp4(settings):
    build_fixtures(settings, allow_fetch=False)
    completed = subprocess.run([sys.executable, str(PROBES_DIR / "probe_python.py"), "sgp4", "-",
                                str(settings.fixtures_path)], capture_output=True, text=True, timeout=120)
    report = json.loads(completed.stdout.strip().splitlines()[-1])
    assert "fatal" not in report, report
    fixtures = json.loads(settings.fixtures_path.read_text())
    result = classify_run(report, fixtures)
    assert result["control"] == "pass"
    assert result["alpha5"] == "pass"  # pinned sgp4 2.27 decodes Alpha-5
    assert result["verdict"] == "sees"


@pytest.mark.parametrize("observation,expected", [
    ({"satnum": 100000, "error_code": 0, "position_error_km": 0.1}, "pass"),
    ({"satnum": 0, "error_code": 2, "position_error_km": None}, "wrong_id"),
    ({"satnum": "A0000", "error_code": 0, "position_error_km": 0.1}, "raw_id"),
    ({"satnum": 100000, "error_code": 0, "position_error_km": 50.0}, "bad_orbit"),
    ({"exception": "ValueError: boom"}, "crash"),
    ({"supported": False}, "unsupported"),
])
def test_classify_check(observation, expected):
    base = {"exception": None, "satnum": None, "error_code": None, "position_error_km": None}
    assert classify_check({**base, **observation}, 100000, 5.0, expected_raw_id="A0000") == expected


def test_scorecard_status_uses_release_dates():
    runs = [
        {"status": "ok", "version": "2.12", "result": {"verdict": "blind", "alpha5": "wrong_id", "silent_failure": True}},
        {"status": "ok", "version": "2.14", "result": {"verdict": "sees", "alpha5": "pass", "silent_failure": False}},
    ]
    decision = decide_status(runs, [], [], {"2.14": "2020-11-01T00:00:00Z"})
    assert decision["status"] == "fixed_before_headline"
    assert decision["silent_failure_versions"] == ["2.12"]
    assert decide_status([], [], [{"kind": "pr", "state": "open"}], {})["status"] == "fix_pending"
    assert decide_status([], [], [], {})["status"] == "unknown"
    assert version_key("2.9") < version_key("2.14")


def test_manual_results_validate_and_replace(settings):
    record_manual(settings, {"tool": "Gpredict", "version": "2.3", "alpha5": "wrong_id"})
    record_manual(settings, {"tool": "gpredict", "version": "2.3", "alpha5": "pass"})
    entries = load_manual(settings)
    assert len(entries) == 1 and entries[0]["verdict"] == "sees"
    with pytest.raises(ManualResultError):
        record_manual(settings, {"tool": "X", "version": "1", "alpha5": "maybe"})
    with pytest.raises(ManualResultError):
        record_manual(settings, {"tool": "X", "version": "1", "alpha5": "pass", "evidence_url": "javascript:alert(1)"})


def test_pass_check_finds_pass_and_scales_error(settings):
    start = datetime(2008, 9, 21, tzinfo=timezone.utc)
    result = check_pass_for_catalog_number(settings, 100000, Station(51.5, -0.1, 20, 3.0), start=start,
                                           allow_fetch=False)
    assert result["found"]
    assert result["pass"]["max_elevation_deg"] >= 10
    assert result["pointing_error_deg"]["low"] < result["pointing_error_deg"]["high"]
    later = check_pass_for_catalog_number(settings, 100000, Station(51.5, -0.1, 20, 3.0),
                                          start=datetime(2008, 10, 20, tzinfo=timezone.utc), allow_fetch=False)
    assert later["data_age_days"] > 25 and later["stale"]
    assert later["position_error_km"]["high"] > result["position_error_km"]["high"]


def test_pass_check_validates_station(settings):
    with pytest.raises(PassCheckError):
        check_pass_for_catalog_number(settings, 100000, Station(95, 0), allow_fetch=False)


def test_pointing_verdict_thresholds():
    assert pointing_verdict(0.5, 3.0) == "on_target"
    assert pointing_verdict(1.2, 3.0) == "marginal"
    assert pointing_verdict(2.0, 3.0) == "likely_miss"


def test_merged_fix_without_audit_is_reported():
    related = [
        {"kind": "pr", "state": "closed", "title": "Add Alpha-5 support", "merged_at": None, "number": 1},
        {"kind": "pr", "state": "merged", "title": "Parse Alpha-5 NORAD numbers", "number": 2,
         "url": "https://example.org/2", "merged_at": "2026-11-14T10:00:00Z"},
        {"kind": "pr", "state": "merged", "title": "Fix Doppler bug", "number": 3, "merged_at": "2026-01-01T00:00:00Z"},
    ]
    assert find_merged_fix(related)["number"] == 2
    unreleased = decide_status([], [], related, {"2.7": "2026-11-01T00:00:00Z"})
    assert unreleased["status"] == "fix_merged" and unreleased["fix_released_in"] is None
    released = decide_status([], [], related, {"2.7": "2026-11-01T00:00:00Z", "2.8": "2026-12-01T00:00:00Z"})
    assert released["status"] == "fix_released" and released["fix_released_in"] == "2.8"


@pytest.mark.parametrize("title,body,expected", [
    ("Parse Alpha-5 NORAD catalog numbers in TLE data", "", True),
    ("sgp4init() satellite number limitation exceeded", "satnum over 99999 with Alpha 5", True),
    ("Preserve classification when importing OMM elements", "", True),
    ("Fix strftime microseconds on Windows", "Pads to six digit microseconds", False),
    ("Fix EarthSatellite.epoch truncation", "Seen while loading an OMM file", False),
    ("Doppler control bug on Icom IC-9700", "", False),
])
def test_related_work_relevance(title, body, expected):
    assert is_relevant(title, body) is expected


# ---- partial verdicts, paired installs and reclassification ----

def _report(alpha5, omm, satnum):
    good = {"exception": None, "satnum": 25544, "error_code": 0, "position_error_km": 0.1}
    return {"checks": {
        "control": good,
        "alpha5": {"exception": None, "satnum": satnum, "error_code": 0 if alpha5 else 2,
                   "position_error_km": 0.1 if alpha5 else None},
        "omm": ({"exception": None, "satnum": 100000, "error_code": 0, "position_error_km": 0.1}
                if omm else {"supported": False}),
    }}


FIXTURES = {"target": {"catalog_number": 100000, "tle": ["1 A0000U", "2 A0000"]},
            "control": {"catalog_number": 25544}, "position_tolerance_km": 5.0}


def test_omm_only_support_is_partial_not_fixed():
    raw_id = classify_run(_report(True, True, "A0000"), FIXTURES)  # satellite.js 6+
    assert raw_id["verdict"] == "partial" and "raw ID" in raw_id["summary"]
    silent = classify_run(_report(False, True, 0), FIXTURES)       # python-sgp4 2.13
    assert silent["verdict"] == "partial" and silent["silent_failure"]
    assert classify_run(_report(True, False, 100000), FIXTURES)["verdict"] == "sees"


def test_saved_audit_is_reclassified_on_load(settings):
    from blindspot.audit.matrix import load_audit
    from blindspot.store import write_json
    write_json(settings.results_dir / "audit.json", {
        "target": {"catalog_number": 100000, "name": "X", "epoch": "2026-01-01"}, "target_tle": FIXTURES["target"]["tle"],
        "control": {"catalog_number": 25544, "name": "ISS"},
        "runs": [{"library": "satellite.js", "version": "7.2.0", "status": "ok",
                  "result": {"verdict": "sees"}, "raw": _report(True, True, "A0000")["checks"]}]})
    assert load_audit(settings)["runs"][0]["result"]["verdict"] == "partial"


def test_paired_version_is_newest_release_before_the_library(settings, monkeypatch):
    from blindspot.audit import matrix
    from blindspot.audit.libraries import get_library
    dates = {"skyfield": {"1.48": "2024-02-20T00:00:00Z"},
             "sgp4": {"2.22": "2023-04-01T00:00:00Z", "2.23": "2023-10-01T00:00:00Z",
                      "2.24rc1": "2024-01-01T00:00:00Z", "2.24": "2025-03-01T00:00:00Z"}}
    monkeypatch.setattr(matrix, "_pypi_release_dates", lambda _s, package: dates[package])
    assert matrix.paired_version(settings, get_library("skyfield"), "1.48") == "2.23"


def test_partial_library_and_possible_matches_in_scorecard():
    runs = [{"status": "ok", "version": v, "result": {"verdict": "partial", "alpha5": "raw_id", "omm": "pass"}}
            for v in ("6.0.0", "7.2.0")]
    decision = decide_status(runs, [], [], {"6.0.0": "2025-01-01T00:00:00Z"})
    assert decision["status"] == "partial" and decision["raw_id_versions"] == ["6.0.0", "7.2.0"]
    assert decision["first_omm_tested_version"] == "6.0.0"
    possible = [{"kind": "pr", "state": "open", "match": "possible", "title": "OMM epoch"}]
    assert decide_status([], [], possible, {})["status"] == "unknown"


def test_relevance_labels_and_humanised_errors():
    from blindspot.scorecard import humanise_error, relevance
    assert relevance("Alpha-5 support", "") == "specific"
    assert relevance("Read OMM XML", "") == "possible"
    message = humanise_error("GitHub issue search", "https://api.github.com/search/issues returned HTTP 403")
    assert "rate limit" in message["message"] and "GITHUB_TOKEN" in message["message"]


# ---- pass-check edge cases ----

def _record(settings, **changes):
    from blindspot.ingest import load_gp
    record = next(r for r in load_gp(settings.raw_dir / "gp_active.json") if int(r["NORAD_CAT_ID"]) == 100000)
    return {**record, **changes}


def test_pass_in_progress_is_reported_from_now(settings):
    from datetime import timedelta
    from blindspot.passcheck import check_pass
    station = Station(51.5, -0.1, 20, 3.0)
    first = check_pass(_record(settings), station, start=datetime(2008, 9, 21, tzinfo=timezone.utc))
    rise = datetime.fromisoformat(first["pass"]["rise"])
    during = check_pass(_record(settings), station, start=rise + timedelta(seconds=90))
    assert during["found"] and during["pass"]["in_progress"]
    assert during["pass"]["set"] == first["pass"]["set"]
    assert len(first["track"]) == 60 and first["track"][0]["t"] < 0


def test_model_not_applied_outside_low_earth_orbit(settings):
    from blindspot.passcheck import check_pass
    geo = _record(settings, MEAN_MOTION=1.00273791, ECCENTRICITY=0.0002, INCLINATION=0.05)
    outcomes = set()
    for lon in range(-180, 180, 45):
        result = check_pass(geo, Station(0.0, float(lon), 0, 3.0, 5.0),
                            start=datetime(2008, 9, 21, tzinfo=timezone.utc), search_hours=24)
        assert result["model_valid"] is False
        outcomes.add(result.get("reason") or result.get("verdict"))
    assert "always_visible" in outcomes and "below_horizon" in outcomes


def test_manual_evidence_screenshot_is_copied_into_docs(tmp_path, monkeypatch):
    from blindspot.audit import manual
    monkeypatch.setattr(manual, "PROJECT_ROOT", tmp_path)
    shot = tmp_path / "shot.PNG"
    shot.write_bytes(b"\x89PNG")
    path = manual.save_evidence(shot, "Gpredict", "2.7")
    assert path == "evidence/gpredict-2.7.png" and (tmp_path / "docs" / path).exists()
    with pytest.raises(manual.ManualResultError):
        manual.save_evidence(tmp_path / "missing.png", "Gpredict", "2.7")


def test_manual_accepts_local_evidence_and_raw_id(settings):
    from blindspot.audit.manual import ManualResultError, record_manual
    entry = record_manual(settings, {"tool": "Gpredict", "version": "2.7", "alpha5": "raw_id",
                                     "evidence_url": "evidence/gpredict-2.7.png"})
    assert entry["verdict"] == "partial" and entry["evidence_url"] == "evidence/gpredict-2.7.png"
    with pytest.raises(ManualResultError):
        record_manual(settings, {"tool": "Gpredict", "version": "2.7", "alpha5": "pass",
                                 "evidence_url": "evidence/../secret.png"})
