from datetime import date

import pytest

from blindspot.census import compute_census, dedupe_history, run_census
from blindspot.ingest import DataError, load_gp, load_satcat, parse_satcat
from blindspot.store import write_json


def test_census_counts_sample(settings):
    satcat = load_satcat(settings.raw_dir / "satcat.csv")
    gp = load_gp(settings.raw_dir / "gp_active.json")
    result = compute_census(satcat, gp, today=date(2026, 12, 12))
    # In orbit with elements: 25544, 30001, 100000, 100120, 100250, 270010 (decayed and NCE rows excluded)
    assert result["tracked_in_orbit"] == 6
    assert result["blind_in_orbit"] == 4
    assert result["blind_analyst_range"] == 1
    assert result["active_payloads_blind"] == 1
    assert result["highest_catalog_number"] == 100260
    assert result["numbers_assigned_since_headline"] == 261
    assert result["days_since_headline"] == 154
    assert [o["catalog_number"] for o in result["newest_blind_objects"]] == [100250, 100120, 100000]


def test_history_gets_one_point_per_download(settings):
    run_census(settings)
    run_census(settings)  # same cached download: no new point
    assert (settings.results_dir / "census.json").exists()
    history = settings.results_dir / "census_history.jsonl"
    assert len(history.read_text().strip().splitlines()) == 1
    write_json(settings.raw_dir / "satcat.csv.meta.json", {"url": "test", "fetched_at": "2099-01-01T00:00:00+00:00"})
    run_census(settings)  # a newer download adds one
    assert len(history.read_text().strip().splitlines()) == 2


def test_census_reports_data_age_and_stale_fallback(settings):
    meta = settings.raw_dir / "satcat.csv.meta.json"
    write_json(meta, {"url": "test", "fetched_at": "2026-12-01T00:00:00+00:00",
                      "last_failed_at": "2026-12-02T00:00:00+00:00"})
    result = run_census(settings)
    assert result["data_sources"]["satcat"]["stale"] is True
    assert result["data_sources"]["satcat"]["fetched_at"] == "2026-12-01T00:00:00+00:00"


def test_dedupe_history_collapses_repeats_without_data_at():
    rows = [{"at": "2026-12-01T01:00:00", "blind_in_orbit": 5, "active_payloads_blind": 1},
            {"at": "2026-12-01T02:00:00", "blind_in_orbit": 5, "active_payloads_blind": 1},
            {"at": "2026-12-02T01:00:00", "blind_in_orbit": 6, "active_payloads_blind": 1}]
    assert len(dedupe_history(rows)) == 2


def test_satcat_with_missing_columns_is_rejected():
    with pytest.raises(DataError, match="missing expected columns"):
        parse_satcat("NAME,ID\nX,1\n")


def test_active_count_is_reconciled_with_census_payloads(settings):
    from blindspot.census import compute_census
    from blindspot.ingest import load_gp, load_satcat
    c = compute_census(load_satcat(settings.raw_dir / "satcat.csv"), load_gp(settings.raw_dir / "gp_active.json"))
    rec = c["active_reconciliation"]
    assert rec["active_six_digit"] == c["active_payloads_blind"]
    assert sum(rec["active_by_type"].values()) == rec["active_six_digit"]
    assert rec["census_payloads"] == c["blind_by_type"].get("Payload", 0)
