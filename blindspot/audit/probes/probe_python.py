"""Standalone probe run in a subprocess against one installed version of a Python library.

Usage: python probe_python.py <library> <site_dir or '-'> <fixtures.json>
Prints one JSON object with raw observations; classification happens in the parent process.
This file deliberately imports nothing from Blindspot so each run is isolated.
"""

import json
import logging
import math
import sys
import traceback
import warnings


def _dist(a, b):
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def _capture():
    records = []

    class Handler(logging.Handler):
        def emit(self, record):
            records.append(record.getMessage())

    handler = Handler()
    logging.getLogger().addHandler(handler)
    return records, handler


def _observe(build, propagate_at, obj, fixtures):
    """Build a satellite object and propagate it to the check time and the stale time."""
    out = {"exception": None, "satnum": None, "error_code": None, "position_error_km": None,
           "stale_warned": False, "stale_messages": []}
    try:
        sat, satnum = build()
        out["satnum"] = satnum
        err, pos = propagate_at(sat, obj["check_time"])
        out["error_code"] = err
        if pos is not None and all(math.isfinite(v) for v in pos):
            out["position_error_km"] = _dist(pos, obj["reference_position_km"])
        log_records, handler = _capture()
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            try:
                propagate_at(sat, obj["stale_time"])
            except Exception as exc:  # an exception about age is also a warning to the user
                out["stale_messages"].append(f"exception: {exc}")
        logging.getLogger().removeHandler(handler)
        out["stale_messages"] += [str(w.message) for w in caught] + log_records
        out["stale_warned"] = bool(out["stale_messages"])
    except Exception as exc:
        out["exception"] = f"{type(exc).__name__}: {exc}"
    return out


def probe_sgp4(fixtures):
    from sgp4.api import Satrec

    def propagate(sat, when):
        err, pos, _vel = sat.sgp4(when["jd"], when["fr"])
        return err, (list(pos) if err == 0 else None)

    def from_tle(obj):
        def build():
            sat = Satrec.twoline2rv(obj["tle"][0], obj["tle"][1])
            return sat, sat.satnum
        return build

    result = {
        "control": _observe(from_tle(fixtures["control"]), propagate, fixtures["control"], fixtures),
        "alpha5": _observe(from_tle(fixtures["target"]), propagate, fixtures["target"], fixtures),
    }
    try:
        from sgp4 import omm
    except ImportError:
        result["omm"] = {"supported": False}
    else:
        def build_omm():
            sat = Satrec()
            fields = {k: (v if isinstance(v, str) else str(v)) for k, v in fixtures["target"]["omm"].items()}
            omm.initialize(sat, fields)
            return sat, sat.satnum
        result["omm"] = dict(_observe(build_omm, propagate, fixtures["target"], fixtures), supported=True)
    return result


def probe_skyfield(fixtures):
    from skyfield.api import EarthSatellite, load

    ts = load.timescale(builtin=True)

    def propagate(sat, when):
        # Skyfield keeps its parsed SGP4 model on `.model`; propagate it in TEME for comparison.
        err, pos, _vel = sat.model.sgp4(when["jd"], when["fr"])
        sat.at(ts.tt_jd(when["jd"] + when["fr"]))  # exercise Skyfield's own path for warnings
        return err, (list(pos) if err == 0 else None)

    def from_tle(obj):
        def build():
            sat = EarthSatellite(obj["tle"][0], obj["tle"][1], obj["name"], ts)
            return sat, sat.model.satnum
        return build

    result = {
        "control": _observe(from_tle(fixtures["control"]), propagate, fixtures["control"], fixtures),
        "alpha5": _observe(from_tle(fixtures["target"]), propagate, fixtures["target"], fixtures),
    }
    if hasattr(EarthSatellite, "from_omm"):
        def build_omm():
            sat = EarthSatellite.from_omm(ts, fixtures["target"]["omm"])
            return sat, sat.model.satnum
        result["omm"] = dict(_observe(build_omm, propagate, fixtures["target"], fixtures), supported=True)
    else:
        result["omm"] = {"supported": False}
    return result


PROBES = {"sgp4": probe_sgp4, "skyfield": probe_skyfield}


def main(argv):
    if len(argv) != 4:
        print(json.dumps({"fatal": "usage: probe_python.py <library> <site_dir|-> <fixtures.json>"}))
        return 2
    library, site_dir, fixtures_path = argv[1], argv[2], argv[3]
    if site_dir != "-":
        sys.path.insert(0, site_dir)
    try:
        with open(fixtures_path, encoding="utf-8") as handle:
            fixtures = json.load(handle)
        probe = PROBES[library]
        from importlib import metadata
        versions = {"library": metadata.version(library)}
        try:
            versions["sgp4"] = metadata.version("sgp4")
        except metadata.PackageNotFoundError:
            pass
        report = {"versions": versions, "checks": probe(fixtures)}
    except Exception as exc:
        report = {"fatal": f"{type(exc).__name__}: {exc}", "traceback": traceback.format_exc()[-2000:]}
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
