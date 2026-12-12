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
