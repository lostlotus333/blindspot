"""The dashboard rebuilds each satellite's TLE and OMM record in the browser (web/app.js).

These tests run that JavaScript under Node against the globe data built from the test fixtures and check it
writes exactly what blindspot/tle.py writes from the original OMM records: same TLE lines, same EPOCH text.
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from blindspot.ingest import load_gp, load_satcat
from blindspot.sky import build_sky
from blindspot.tle import omm_to_tle, parse_omm_epoch

NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node is not installed")
APP_JS = Path(__file__).resolve().parents[1] / "web" / "app.js"

# Runs the TLE/OMM helpers from web/app.js on every globe row and prints what they produce.
HARNESS = r"""
const fs = require("fs");
const src = fs.readFileSync(process.argv[1], "utf8");
const block = src.slice(src.indexOf("  const A5 = "), src.indexOf("  // A TLE line with per-field colours"));
const lib = new Function("SIX", "ALPHA5_MAX", block + "; return { objectTle, isoToUs, ommEpoch };")(100000, 339999);
const sky = JSON.parse(fs.readFileSync(0, "utf8"));
const out = {};
for (const [list, fields] of [[sky.objects, sky.fields], [sky.objects_compact, sky.compact_fields]]) {
  const ix = Object.fromEntries(fields.map((f, k) => [f, k]));
  for (const r of list) {
    const g = (n) => r[ix[n]];
    const epochUs = ix.epoch !== undefined ? lib.isoToUs(g("epoch")) : Number(g("epoch_us"));
    const o = { catnr: g("catalog_number"), objectId: g("object_id"), epochUs, full: true,
      mmDot: g("mean_motion_dot"), mmDdot: g("mean_motion_ddot"), bstar: g("bstar"), elset: g("element_set_no"),
      rev: g("rev_at_epoch"), inc: g("inclination"), raanDeg: g("ra_of_asc_node"), ecc: g("eccentricity"),
      argpDeg: g("arg_of_pericenter"), maDeg: g("mean_anomaly"), meanMotion: g("mean_motion") };
    out[o.catnr] = { tle: lib.objectTle(o), epoch: lib.ommEpoch(epochUs) };
  }
}
process.stdout.write(JSON.stringify(out));
"""


def test_browser_tle_and_epoch_match_python(settings):
    gp = load_gp(settings.raw_dir / "gp_active.json")
    sky = build_sky(load_satcat(settings.raw_dir / "satcat.csv"), gp)
    result = subprocess.run([NODE, "-e", HARNESS, str(APP_JS)], input=json.dumps(sky),
                            capture_output=True, text=True, timeout=60, check=True)
    browser = json.loads(result.stdout)
    assert len(browser) == len(gp)
    for record in gp:
        catnr = str(int(record["NORAD_CAT_ID"]))
        assert browser[catnr]["tle"] == list(omm_to_tle(record)), catnr
        # EPOCH keeps its microseconds, as CelesTrak publishes it.
        assert browser[catnr]["epoch"] == parse_omm_epoch(record["EPOCH"]).strftime("%Y-%m-%dT%H:%M:%S.%f"), catnr
    assert browser["100000"]["tle"][0].startswith("1 A0000U ")
