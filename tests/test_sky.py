from blindspot.ingest import load_gp, load_satcat
from blindspot.sky import COMPACT_FIELDS, SKY_FIELDS, build_sky, library_views, load_sky, run_sky


def _rows_by_number(sky):
    index = sky["fields"].index("catalog_number")
    return {row[index]: dict(zip(sky["fields"], row)) for row in sky["objects"]}


def test_build_sky_includes_every_active_object(settings):
    satcat = load_satcat(settings.raw_dir / "satcat.csv")
    gp = load_gp(settings.raw_dir / "gp_active.json")
    sky = build_sky(satcat, gp)
    rows = _rows_by_number(sky)
    assert sky["fields"] == list(SKY_FIELDS)
    assert 100000 in rows and rows[100000]["alpha5"] == "A0000"
    assert 25544 in rows  # anchors are always kept, even with a tiny sample
    assert sky["counts"]["six_digit_shown"] == sky["counts"]["six_digit_active"]
    assert rows[100000]["owner"] == "POR" and rows[100000]["type"] == "Payload"
    assert all(len(row) == len(SKY_FIELDS) for row in sky["objects"])
    compact = sky["objects_compact"]
    assert all(len(row) == len(COMPACT_FIELDS) for row in compact)
    assert len(rows) + len(compact) == sky["counts"]["active_total"]  # nothing sampled away
    assert all(row[0] < 100000 for row in compact)


def test_malformed_records_are_skipped(settings):
    satcat = load_satcat(settings.raw_dir / "satcat.csv")
    gp = load_gp(settings.raw_dir / "gp_active.json")
    broken = dict(gp[0], NORAD_CAT_ID=100500, EPOCH="not a date")
    sky = build_sky(satcat, gp + [broken])
    assert 100500 not in _rows_by_number(sky)


def test_library_views_group_ok_runs():
    audit = {"runs": [
        {"library": "sgp4", "display_name": "python-sgp4", "version": "2.12", "status": "ok",
         "result": {"verdict": "blind", "alpha5": "wrong_id", "omm": "unsupported", "alpha5_satnum_seen": 0,
                    "silent_failure": True}},
        {"library": "sgp4", "display_name": "python-sgp4", "version": "2.27", "status": "ok",
         "result": {"verdict": "sees", "alpha5": "pass", "omm": "pass", "alpha5_satnum_seen": 100000}},
        {"library": "satellite.js", "display_name": "satellite.js", "version": "4.1.4", "status": "install_failed"},
    ]}
    views = library_views(audit)
    assert len(views) == 1 and [v["version"] for v in views[0]["versions"]] == ["2.12", "2.27"]
    assert views[0]["versions"][0]["silent_failure"] is True
    assert library_views(None) == []


def test_run_and_load_sky(settings):
    assert load_sky(settings) is None
    run_sky(settings)
    sky = load_sky(settings, audit=None)
    assert sky["objects"] and sky["library_views"] == [] and sky["audit_target"] is None
