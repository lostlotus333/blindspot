"""Runs the real satellite.js probe script against a stub library, so the Node side is tested without npm."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from blindspot.audit.matrix import PROBES_DIR

NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node is not installed")

STUB = """
// A stand-in for satellite.js: echoes the catalog-number field as text, like the real library.
exports.twoline2satrec = (l1, l2) => ({ satnum: l1.slice(2, 7), error: 0 });
exports.propagate = (satrec, date) => {
  if (date.getUTCFullYear() < 2000) console.warn("stale");
  return { position: { x: 7000, y: 0, z: 0 } };
};
"""


def _install_stub(root: Path, with_omm: bool) -> Path:
    pkg = root / "node_modules" / "satellite.js"
    pkg.mkdir(parents=True)
    source = STUB + ("exports.json2satrec = (omm) => ({ satnum: String(omm.NORAD_CAT_ID), error: 0 });\n"
                     if with_omm else "")
    (pkg / "index.js").write_text(source, encoding="utf-8")
    (pkg / "package.json").write_text(json.dumps({"name": "satellite.js", "version": "9.9.9", "main": "index.js"}),
                                      encoding="utf-8")
    (root / "package.json").write_text('{"name":"probe-test","private":true}', encoding="utf-8")
    return root


def _fixtures(tmp_path: Path) -> Path:
    def obj(satnum: str, catnr: int) -> dict:
        return {"tle": [f"1 {satnum}U 26067CY  26345.78123248  .00008446  00000-0  36366-3 0  9995",
                        f"2 {satnum}  97.4833 302.8659 0009548 101.0081 259.2230 15.22813090  1234"],
                "omm": {"NORAD_CAT_ID": catnr},
                "check_time": {"iso": "2026-12-12T00:00:00Z"},
                "stale_time": {"iso": "2027-01-11T00:00:00Z"},
                "reference_position_km": [7000.5, 0, 0]}
    path = tmp_path / "fixtures.json"
    path.write_text(json.dumps({"control": obj("25544", 25544), "target": obj("A0000", 100000)}), encoding="utf-8")
    return path


def _run(install: Path, fixtures: Path) -> dict:
    out = subprocess.run([NODE, str(PROBES_DIR / "probe_js.mjs"), str(install), str(fixtures)],
                         capture_output=True, text=True, timeout=60)
    return json.loads(out.stdout.strip().splitlines()[-1])


def test_probe_reports_raw_alpha5_id_and_omm(tmp_path):
    result = _run(_install_stub(tmp_path / "lib", with_omm=True), _fixtures(tmp_path))
    assert result["versions"]["library"] == "9.9.9"
    checks = result["checks"]
    assert checks["control"]["satnum"] == 25544          # numeric text is converted
    assert checks["alpha5"]["satnum"] == "A0000"         # Alpha-5 text stays raw
    assert checks["alpha5"]["position_error_km"] == pytest.approx(0.5)
    assert checks["alpha5"]["stale_warned"] is False
    assert checks["omm"]["supported"] is True and checks["omm"]["satnum"] == 100000


def test_probe_without_json2satrec_marks_omm_unsupported(tmp_path):
    result = _run(_install_stub(tmp_path / "lib", with_omm=False), _fixtures(tmp_path))
    assert result["checks"]["omm"] == {"supported": False}


def test_probe_reports_fatal_for_missing_library(tmp_path):
    (tmp_path / "empty").mkdir()
    (tmp_path / "empty" / "package.json").write_text("{}", encoding="utf-8")
    result = _run(tmp_path / "empty", _fixtures(tmp_path))
    assert "fatal" in result
