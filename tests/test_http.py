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


def test_unknown_catalog_number_is_a_clean_data_error(settings, monkeypatch):
    monkeypatch.setattr(bs_http.httpx, "Client",
                        _fake_client(lambda request: httpx.Response(404, text="No GP data found")))
    with pytest.raises(DataError, match="no orbit data"):
        find_gp_record(settings, 999_999)


def test_failed_download_falls_back_to_stale_cache(settings, monkeypatch):
    monkeypatch.setattr(bs_http.httpx, "Client",
                        _fake_client(lambda request: httpx.Response(503, text="busy")))
    result = bs_http.fetch_cached(settings, "https://example.org/satcat.csv", "satcat.csv", force=True)
    assert result.from_cache and result.stale
