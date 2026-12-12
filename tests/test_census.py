from datetime import date

import pytest

from blindspot.census import compute_census, run_census
from blindspot.ingest import DataError, load_gp, load_satcat, parse_satcat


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


def test_run_census_writes_result_and_history(settings):
    run_census(settings)
    run_census(settings)
    assert (settings.results_dir / "census.json").exists()
    lines = (settings.results_dir / "census_history.jsonl").read_text().strip().splitlines()
    assert len(lines) == 2


def test_satcat_with_missing_columns_is_rejected():
    with pytest.raises(DataError, match="missing expected columns"):
        parse_satcat("NAME,ID\nX,1\n")
