"""Trusted reference propagation built directly from OMM fields (no TLE text involved)."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping

from sgp4 import omm
from sgp4.api import Satrec, jday

from .tle import normalise_omm, parse_omm_epoch


class PropagationError(RuntimeError):
    pass


def satrec_from_omm(fields: Mapping[str, Any]) -> Satrec:
    record = normalise_omm(fields)
    sat = Satrec()
    omm.initialize(sat, {key: (str(value) if not isinstance(value, str) else value)
                         for key, value in record.items()})
    if sat.error:
        raise PropagationError(f"SGP4 initialisation failed with error code {sat.error}")
    return sat


def julian_parts(moment: datetime) -> tuple[float, float]:
    moment = moment.astimezone(timezone.utc)
    seconds = moment.second + moment.microsecond / 1e6
    return jday(moment.year, moment.month, moment.day, moment.hour, moment.minute, seconds)


def teme_position_km(sat: Satrec, moment: datetime) -> list[float]:
    jd, fr = julian_parts(moment)
    error, position, _velocity = sat.sgp4(jd, fr)
    if error:
        raise PropagationError(f"SGP4 propagation error code {error} at {moment.isoformat()}")
    return list(position)


def distance_km(a: list[float], b: list[float]) -> float:
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def check_time_for(fields: Mapping[str, Any], minutes_after_epoch: float = 60.0) -> datetime:
    return parse_omm_epoch(fields["EPOCH"]) + timedelta(minutes=minutes_after_epoch)
