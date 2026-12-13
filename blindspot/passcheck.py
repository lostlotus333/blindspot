"""Feature 4: the honest pointing check.

Predicts the next pass of a satellite over a ground station and states how far the antenna may be
mis-pointed because the orbit data is old, compared with the antenna's beamwidth.

Error model (literature-based, deliberately simple and stated in the output): SGP4 position error
is about 1 km at epoch and grows by roughly 1-3 km per day in low Earth orbit. We report the low
(1 km/day), nominal (2 km/day) and high (3 km/day) cases.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from skyfield.api import EarthSatellite, load, wgs84

from .config import Settings
from .ingest import find_gp_record
from .reference import satrec_from_omm
from .tle import parse_omm_epoch

ERROR_AT_EPOCH_KM = 1.0
GROWTH_KM_PER_DAY = {"low": 1.0, "nominal": 2.0, "high": 3.0}
MODEL_SOURCE = ("Typical SGP4/TLE accuracy: ~1 km at epoch, growing ~1-3 km/day in LEO "
                "(Vallado et al.; Skyfield documentation). Not valid for manoeuvring satellites.")
# Below ~11 revolutions a day an object is above low Earth orbit and the error model does not apply.
LEO_MIN_MEAN_MOTION = 11.0
TRACK_POINTS = 60
TRACK_MARGIN_S = 90
_TS = None


class PassCheckError(ValueError):
    pass


@dataclass(frozen=True)
class Station:
    latitude_deg: float
    longitude_deg: float
    altitude_m: float = 0.0
    beamwidth_deg: float = 30.0
    min_elevation_deg: float = 10.0

    def validate(self) -> None:
        if not -90 <= self.latitude_deg <= 90:
            raise PassCheckError("latitude must be between -90 and 90 degrees")
        if not -180 <= self.longitude_deg <= 180:
            raise PassCheckError("longitude must be between -180 and 180 degrees")
        if not -500 <= self.altitude_m <= 9000:
            raise PassCheckError("altitude must be between -500 and 9000 metres")
        if not 0.1 <= self.beamwidth_deg <= 180:
            raise PassCheckError("beamwidth must be between 0.1 and 180 degrees")
        if not 0 <= self.min_elevation_deg < 90:
            raise PassCheckError("minimum elevation must be between 0 and 90 degrees")


def _timescale():
    global _TS
    if _TS is None:
        _TS = load.timescale(builtin=True)
    return _TS


def position_error_km(age_days: float) -> dict[str, float]:
    age = abs(age_days)
    return {case: ERROR_AT_EPOCH_KM + rate * age for case, rate in GROWTH_KM_PER_DAY.items()}


def pointing_verdict(error_deg: float, beamwidth_deg: float) -> str:
    half = beamwidth_deg / 2
    if error_deg <= half / 2:
        return "on_target"
    if error_deg <= half:
        return "marginal"
    return "likely_miss"


def model_applies(mean_motion_rev_per_day: float) -> bool:
    """The 1-3 km/day growth figures are for low Earth orbit (more than ~11 revolutions a day)."""
    return mean_motion_rev_per_day >= LEO_MIN_MEAN_MOTION


def _pair_events(times, events, t0) -> list[dict[str, Any]]:
    """Group rise/culminate/set events into passes. A pass already in progress at the start counts from t0."""
    passes: list[dict[str, Any]] = []
    current: dict[str, Any] = {}
    for t, event in zip(times, events):
        if event == 0:
            current = {"rise": t}
        elif event == 1:
            if "rise" not in current and not passes:
                current = {"rise": t0, "in_progress": True}
            if "rise" in current:
                current["culminate"] = t
        elif event == 2:
            if "rise" not in current and not passes:
                current = {"rise": t0, "in_progress": True}
            if "rise" in current:
                current.setdefault("culminate", current["rise"])  # already past its highest point
                current["set"] = t
                passes.append(current)
            current = {}
    return passes


def _track(satellite, site, rise, set_, ts, points: int = TRACK_POINTS) -> list[dict[str, float]]:
    """Sky positions from shortly before rise to shortly after set, for the sky plot."""
    start = rise.utc_datetime() - timedelta(seconds=TRACK_MARGIN_S)
    end = set_.utc_datetime() + timedelta(seconds=TRACK_MARGIN_S)
    step = (end - start) / (points - 1)
    when = [start + step * i for i in range(points)]
    alt, az, distance = (satellite - site).at(ts.from_datetimes(when)).altaz()
    rise_dt = rise.utc_datetime()
    return [{"t": round((w - rise_dt).total_seconds(), 1), "alt": round(float(a), 3),
             "az": round(float(z), 3), "range_km": round(float(d), 1)}
            for w, a, z, d in zip(when, alt.degrees, az.degrees, distance.km)]


def check_pass(record: dict[str, Any], station: Station, start: datetime | None = None,
               search_hours: float = 24.0) -> dict[str, Any]:
    station.validate()
    if not 1 <= search_hours <= 240:
        raise PassCheckError("search window must be between 1 and 240 hours")
    ts = _timescale()
    start = (start or datetime.now(timezone.utc)).astimezone(timezone.utc)
    epoch = parse_omm_epoch(record["EPOCH"])
    satellite = EarthSatellite.from_satrec(satrec_from_omm(record), ts)
    satellite.name = record.get("OBJECT_NAME", "")
    site = wgs84.latlon(station.latitude_deg, station.longitude_deg, elevation_m=station.altitude_m)
    mean_motion = float(record["MEAN_MOTION"])
    valid = model_applies(mean_motion)

    t0, t1 = ts.from_datetime(start), ts.from_datetime(start + timedelta(hours=search_hours))
    times, events = satellite.find_events(site, t0, t1, altitude_degrees=station.min_elevation_deg)

    base = {
        "satellite": {"catalog_number": int(record["NORAD_CAT_ID"]), "name": record.get("OBJECT_NAME", ""),
                      "epoch": epoch.isoformat(timespec="seconds"), "mean_motion": mean_motion},
        "station": station.__dict__,
        "search_start": start.isoformat(timespec="seconds"),
        "search_hours": search_hours,
        "model_source": MODEL_SOURCE,
        "model_valid": valid,
        "error_model": {"at_epoch_km": ERROR_AT_EPOCH_KM, "growth_km_per_day": GROWTH_KM_PER_DAY},
    }
    if not valid:
        base["model_message"] = (f"This object circles the Earth {mean_motion:.2f} times a day, so it is not in low "
                                 "Earth orbit. The 1-3 km/day error model does not apply, so no verdict is given.")

    passes = _pair_events(times, events, t0)
    if not passes:
        altitude_now = float((satellite - site).at(t0).altaz()[0].degrees)
        if altitude_now >= station.min_elevation_deg:
            return {**base, "found": False, "reason": "always_visible",
                    "message": (f"It stays above {station.min_elevation_deg:g}° for the whole {search_hours:g}-hour "
                                "window (typical of a geostationary satellite), so there is no rise or set to predict.")}
        return {**base, "found": False, "reason": "below_horizon",
                "message": (f"It never climbs above {station.min_elevation_deg:g}° in the next {search_hours:g} hours. "
                            "Try a longer window, a lower minimum elevation, or another station.")}

    nxt = passes[0]
    culminate = nxt["culminate"]
    topocentric = (satellite - site).at(culminate)
    alt, az, distance = topocentric.altaz()
    range_km = float(distance.km)
    velocity_km_s = float(math.sqrt(sum(v ** 2 for v in satellite.at(culminate).velocity.km_per_s)))
    age_days = (culminate.utc_datetime() - epoch).total_seconds() / 86400.0

    result = {
        **base, "found": True,
        "pass": {
            "rise": nxt["rise"].utc_datetime().isoformat(timespec="seconds"),
            "culminate": culminate.utc_datetime().isoformat(timespec="seconds"),
            "set": nxt["set"].utc_datetime().isoformat(timespec="seconds"),
            "in_progress": bool(nxt.get("in_progress")),
            "max_elevation_deg": round(float(alt.degrees), 1),
            "azimuth_at_max_deg": round(float(az.degrees), 1),
            "range_at_max_km": round(range_km, 1),
            "velocity_km_s": round(velocity_km_s, 3),
        },
        "track": _track(satellite, site, nxt["rise"], nxt["set"], ts),
        "data_age_days": round(age_days, 2),
        "stale": age_days > 7,
        "upcoming_passes": len(passes),
    }
    if not valid:
        return {**result, "position_error_km": None, "pointing_error_deg": None, "timing_error_s": None,
                "verdict": "not_applicable", "verdict_nominal": "not_applicable"}

    errors_km = position_error_km(age_days)
    errors_deg = {case: math.degrees(math.atan2(km, range_km)) for case, km in errors_km.items()}
    timing_s = {case: km / velocity_km_s for case, km in errors_km.items()}
    return {
        **result,
        "position_error_km": {k: round(v, 1) for k, v in errors_km.items()},
        "pointing_error_deg": {k: round(v, 2) for k, v in errors_deg.items()},
        "timing_error_s": {k: round(v, 1) for k, v in timing_s.items()},
        "verdict": pointing_verdict(errors_deg["high"], station.beamwidth_deg),
        "verdict_nominal": pointing_verdict(errors_deg["nominal"], station.beamwidth_deg),
    }


def check_pass_for_catalog_number(settings: Settings, catnr: int, station: Station,
                                  start: datetime | None = None, search_hours: float = 24.0,
                                  allow_fetch: bool = True) -> dict[str, Any]:
    if catnr <= 0:
        raise PassCheckError("catalog number must be a positive integer")
    record = find_gp_record(settings, catnr, allow_fetch=allow_fetch)
    return check_pass(record, station, start=start, search_hours=search_hours)
