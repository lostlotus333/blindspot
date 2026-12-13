import httpx
import pytest

from blindspot import http as bs_http
from blindspot.ingest import DataError, find_gp_record


def _fake_client(handler):
    real_client = httpx.Client

    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)
    return factory


def test_number_outside_the_catalog_fails_cleanly_without_a_download(settings, monkeypatch):
    def refuse(request):
        raise AssertionError("must not download")
    monkeypatch.setattr(bs_http.httpx, "Client", _fake_client(refuse))
    with pytest.raises(DataError, match=r"No orbit data for #999999"):
        find_gp_record(settings, 999_999)


def test_catalogued_object_without_orbit_is_a_clean_data_error(settings, monkeypatch):
    satcat = (settings.raw_dir / "satcat.csv").read_text(encoding="utf-8").splitlines()
    header, first = satcat[0], satcat[1]
    columns = header.split(",")
    values = first.split(",")
    values[columns.index("NORAD_CAT_ID")] = "100777"
    (settings.raw_dir / "satcat.csv").write_text("\n".join(satcat + [",".join(values)]) + "\n", encoding="utf-8")
    monkeypatch.setattr(bs_http.httpx, "Client",
                        _fake_client(lambda request: httpx.Response(404, text="No GP data found")))
    with pytest.raises(DataError, match=r"No orbit data for #100777\."):
        find_gp_record(settings, 100_777)


def test_failed_download_falls_back_to_stale_cache(settings, monkeypatch):
    monkeypatch.setattr(bs_http.httpx, "Client",
                        _fake_client(lambda request: httpx.Response(503, text="busy")))
    result = bs_http.fetch_cached(settings, "https://example.org/satcat.csv", "satcat.csv", force=True)
    assert result.from_cache and result.stale
