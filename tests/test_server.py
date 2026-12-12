import time

from fastapi.testclient import TestClient

from blindspot.census import run_census
from blindspot.export import export_static
from blindspot.server import create_app


def _wait(client, job):
    for _ in range(100):
        job = client.get(f"/api/jobs/{job['id']}").json()
        if job["state"] != "running":
            return job
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def test_empty_states_return_404(settings):
    client = TestClient(create_app(settings))
    for path in ("/api/census", "/api/audit", "/api/scorecard", "/api/sky"):
        response = client.get(path)
        assert response.status_code == 404 and "run" in response.json()["detail"].lower()


def test_census_refresh_job_uses_cache(settings):
    client = TestClient(create_app(settings))
    job = _wait(client, client.post("/api/census/refresh").json())
    assert job["state"] == "done", job
    body = client.get("/api/census").json()
    assert body["blind_in_orbit"] == 4 and len(body["history"]) == 1
    sky = client.get("/api/sky").json()
    assert sky["counts"]["six_digit_active"] >= 1 and "library_views" in sky


def test_pass_endpoint_validation_and_result(settings):
    client = TestClient(create_app(settings))
    assert client.get("/api/pass", params={"catnr": 100000, "lat": 200, "lon": 0}).status_code == 422
    assert client.get("/api/pass", params={"catnr": 100000, "lat": 0, "lon": 0, "start": "nope"}).status_code == 422
    ok = client.get("/api/pass", params={"catnr": 100000, "lat": 51.5, "lon": -0.1, "beam": 3,
                                         "start": "2008-09-21T00:00:00Z"})
    assert ok.status_code == 200 and ok.json()["found"]


def test_manual_api_round_trip(settings):
    client = TestClient(create_app(settings))
    created = client.post("/api/manual", json={"tool": "Gpredict", "version": "2.3", "alpha5": "wrong_id"})
    assert created.status_code == 201
    assert client.post("/api/manual", json={"tool": "Gpredict", "version": "2.3", "alpha5": "bogus"}).status_code == 422
    assert len(client.get("/api/manual").json()) == 1
    assert client.delete("/api/manual", params={"tool": "Gpredict", "version": "2.3"}).status_code == 200


def test_index_and_static_served(settings):
    client = TestClient(create_app(settings))
    assert "Blindspot" in client.get("/").text
    assert client.get("/static/app.js").status_code == 200


def test_static_export_embeds_snapshot(settings, tmp_path):
    run_census(settings)
    out = export_static(settings, tmp_path / "index.html")
    html = out.read_text()
    assert "window.BLINDSPOT_SNAPSHOT" in html and "/static/" not in html
    assert '"sky": null' in html  # census alone does not build the sky map
