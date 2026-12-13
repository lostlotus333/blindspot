import pytest

from blindspot.pinscan import TARGETS, PinScanError, max_allowed, pins_below, run_pinscan, scan_items


@pytest.mark.parametrize("spec,first_good,expected", [
    ("2.12", "2.14", True), ("2.13.1", "2.14", True), ("2.14", "2.14", False), ("2.27", "2.14", False),
    ("^4.1.3", "6.0.0", True), ("^5.0.0", "6.0.0", True), ("^6.0.0", "6.0.0", False), ("~5.2.0", "6.0.0", True),
    ("4.x", "6.0.0", True), (">=4.0.0", "6.0.0", False), ("*", "6.0.0", False), ("latest", "6.0.0", False),
])
def test_pins_below(spec, first_good, expected):
    assert pins_below(spec, first_good) is expected


def test_max_allowed_open_ranges():
    assert max_allowed(">=1.0 <2.0") is None and max_allowed("^0.2.3") == (0, 3, 0)


def _item(repo, fragment, fork=False):
    return {"repository": {"full_name": repo, "fork": fork}, "path": "requirements.txt",
            "html_url": f"https://github.com/{repo}/blob/main/requirements.txt", "text_matches": [{"fragment": fragment}]}


def test_scan_items_counts_repositories_once_and_skips_forks():
    sgp4 = TARGETS[0]
    items = [_item("a/one", "numpy\nsgp4==2.12\n"), _item("a/one", "sgp4==2.13"), _item("b/two", "sgp4==2.27"),
             _item("c/fork", "sgp4==2.12", fork=True)]
    assert list(scan_items(sgp4, items)) == ["a/one"]


def test_run_pinscan_with_mocked_search(settings):
    from dataclasses import replace
    with pytest.raises(PinScanError, match="GITHUB_TOKEN"):
        run_pinscan(settings)
    pages = {TARGETS[0].query: [_item("x/old", "sgp4==2.12")],
             TARGETS[1].query: [_item("y/web", '"satellite.js": "^4.1.3"'), _item("z/new", '"satellite.js": "^6.1.0"')]}
    calls = []

    def fake_fetch(_settings, url, headers=None, params=None):
        calls.append(params["q"])
        assert headers["Authorization"].startswith("Bearer ")
        items = pages[params["q"]]
        return {"total_count": len(items), "items": items}

    result = run_pinscan(replace(settings, github_token="t"), fetch=fake_fetch, sleep=lambda _s: None)
    counts = {t["library"]: t["repositories_pinned_below"] for t in result["targets"]}
    assert counts == {"sgp4": 1, "satellite.js": 1} and len(calls) == 2
    assert (settings.results_dir / "pinscan.json").exists()
