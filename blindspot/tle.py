"""TLE / OMM utilities: Alpha-5 codec, checksums, epoch handling and OMM -> TLE formatting.

Everything here is pure Python so it can be tested without network access.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping

from .config import ALPHA5_MAX

# Alpha-5 skips I and O to avoid confusion with 1 and 0. A=10 ... Z=33.
_ALPHA5_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ"

REQUIRED_OMM_FIELDS = (
    "OBJECT_NAME", "OBJECT_ID", "EPOCH", "MEAN_MOTION", "ECCENTRICITY", "INCLINATION",
    "RA_OF_ASC_NODE", "ARG_OF_PERICENTER", "MEAN_ANOMALY", "NORAD_CAT_ID", "BSTAR",
    "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT",
)


class TLEFormatError(ValueError):
    """Raised when values cannot be represented in the fixed-width TLE format."""


def alpha5_encode(number: int) -> str:
    if not isinstance(number, int) or isinstance(number, bool):
        raise TLEFormatError(f"Catalog number must be an int, got {number!r}")
    if number < 0:
        raise TLEFormatError(f"Catalog number must be >= 0, got {number}")
    if number < 100_000:
        return f"{number:05d}"
    if number > ALPHA5_MAX:
        raise TLEFormatError(f"{number} exceeds the Alpha-5 maximum of {ALPHA5_MAX}")
    return _ALPHA5_LETTERS[number // 10_000 - 10] + f"{number % 10_000:04d}"


def alpha5_decode(field: str) -> int:
    text = field.strip()
    if not text:
        raise TLEFormatError("Empty catalog-number field")
    if text.isdigit():
        return int(text)
    head, tail = text[0].upper(), text[1:]
    if head not in _ALPHA5_LETTERS or len(tail) != 4 or not tail.isdigit():
        raise TLEFormatError(f"Not a valid Alpha-5 designator: {field!r}")
    return (_ALPHA5_LETTERS.index(head) + 10) * 10_000 + int(tail)


def tle_checksum(line: str) -> int:
    total = 0
    for char in line[:68]:
        if char.isdigit():
            total += int(char)
        elif char == "-":
            total += 1
    return total % 10


def verify_checksum(line: str) -> bool:
    return len(line) >= 69 and line[68].isdigit() and int(line[68]) == tle_checksum(line)


def parse_omm_epoch(value: str) -> datetime:
    """Parse an OMM EPOCH string into an aware UTC datetime."""
    text = str(value).strip().rstrip("Z")
    if not text:
        raise TLEFormatError("Empty EPOCH")
    if "." in text:
        head, frac = text.split(".", 1)
        text = f"{head}.{(frac + '000000')[:6]}"
    else:
        text = f"{text}.000000"
    try:
        parsed = datetime.strptime(text, "%Y-%m-%dT%H:%M:%S.%f")
    except ValueError as exc:
        raise TLEFormatError(f"Unrecognised EPOCH format: {value!r}") from exc
    return parsed.replace(tzinfo=timezone.utc)


def normalise_omm(fields: Mapping[str, Any]) -> dict[str, Any]:
    """Validate an OMM record and return a copy suitable for sgp4.omm.initialize."""
    missing = [name for name in REQUIRED_OMM_FIELDS if fields.get(name) in (None, "")]
    if missing:
        raise TLEFormatError(f"OMM record is missing fields: {', '.join(missing)}")
    record = dict(fields)
    epoch = parse_omm_epoch(record["EPOCH"])
    record["EPOCH"] = epoch.strftime("%Y-%m-%dT%H:%M:%S.%f")
    record.setdefault("CLASSIFICATION_TYPE", "U")
    record.setdefault("EPHEMERIS_TYPE", 0)
    record.setdefault("ELEMENT_SET_NO", 999)
    record.setdefault("REV_AT_EPOCH", 0)
    for key in ("CLASSIFICATION_TYPE",):
        record[key] = str(record[key]) or "U"
    for key in ("EPHEMERIS_TYPE", "ELEMENT_SET_NO", "REV_AT_EPOCH", "NORAD_CAT_ID"):
        record[key] = int(float(record[key]))
    for key in ("MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE",
                "ARG_OF_PERICENTER", "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT"):
        record[key] = float(record[key])
    if not 0 <= record["ECCENTRICITY"] < 1:
        raise TLEFormatError(f"Eccentricity out of range: {record['ECCENTRICITY']}")
    if record["MEAN_MOTION"] <= 0:
        raise TLEFormatError(f"Mean motion must be positive: {record['MEAN_MOTION']}")
    return record


def _format_epoch(epoch: datetime) -> str:
    start_of_year = datetime(epoch.year, 1, 1, tzinfo=timezone.utc)
    day_of_year = (epoch - start_of_year).total_seconds() / 86400.0 + 1.0
    rounded = round(day_of_year, 8)
    return f"{epoch.year % 100:02d}{rounded:012.8f}"


def _format_decimal_assumed(value: float) -> str:
    """Format |value| < 1 as ' .12345678' / '-.12345678' (10 chars), as for MEAN_MOTION_DOT."""
    if abs(value) >= 1:
        raise TLEFormatError(f"Value too large for the TLE first-derivative field: {value}")
    digits = f"{abs(value):.8f}"[1:]  # drop the leading zero
    return ("-" if value < 0 else " ") + digits


def _format_exponent(value: float) -> str:
    """Format as the TLE assumed-decimal exponent field, e.g. -0.11606e-4 -> '-11606-4' (8 chars)."""
    if value == 0:
        return " 00000-0"
    sign = "-" if value < 0 else " "
    magnitude = abs(value)
    exponent = math.floor(math.log10(magnitude)) + 1
    mantissa = round(magnitude / 10 ** exponent * 100_000)
    if mantissa >= 100_000:
        mantissa //= 10
        exponent += 1
    if not -9 <= exponent <= 9:
        raise TLEFormatError(f"Exponent out of TLE range for value {value}")
    exp_sign = "-" if exponent < 0 else "+"
    return f"{sign}{mantissa:05d}{exp_sign}{abs(exponent)}"


def _format_intl_designator(object_id: str) -> str:
    text = str(object_id).strip()
    if len(text) >= 9 and text[4] == "-":
        return f"{text[2:4]}{text[5:8]}{text[8:]}".ljust(8)[:8]
    return text.replace("-", "").ljust(8)[:8]


def omm_to_tle(fields: Mapping[str, Any]) -> tuple[str, str]:
    """Render an OMM record as two TLE lines, using Alpha-5 for catalog numbers >= 100000."""
    record = normalise_omm(fields)
    satnum = alpha5_encode(record["NORAD_CAT_ID"])
    epoch = parse_omm_epoch(record["EPOCH"])
    ecc_digits = f"{record['ECCENTRICITY']:.7f}"[2:]
    elset = record["ELEMENT_SET_NO"] % 10_000
    rev = record["REV_AT_EPOCH"] % 100_000

    line1 = (
        f"1 {satnum}{record['CLASSIFICATION_TYPE'][:1]} {_format_intl_designator(record['OBJECT_ID'])} "
        f"{_format_epoch(epoch)} {_format_decimal_assumed(record['MEAN_MOTION_DOT'])} "
        f"{_format_exponent(record['MEAN_MOTION_DDOT'])} {_format_exponent(record['BSTAR'])} "
        f"{record['EPHEMERIS_TYPE'] % 10} {elset:4d}"
    )
    line2 = (
        f"2 {satnum} {record['INCLINATION']:8.4f} {record['RA_OF_ASC_NODE']:8.4f} {ecc_digits} "
        f"{record['ARG_OF_PERICENTER']:8.4f} {record['MEAN_ANOMALY']:8.4f} "
        f"{record['MEAN_MOTION']:11.8f}{rev:5d}"
    )
    if len(line1) != 68 or len(line2) != 68:
        raise TLEFormatError(f"Formatted TLE has wrong width ({len(line1)}, {len(line2)})")
    return line1 + str(tle_checksum(line1)), line2 + str(tle_checksum(line2))


def tle_to_omm(name: str, line1: str, line2: str) -> dict[str, Any]:
    """Parse a TLE into OMM-style fields (used for test data and round-trip checks)."""
    if not (line1.startswith("1 ") and line2.startswith("2 ")):
        raise TLEFormatError("TLE lines must start with '1 ' and '2 '")
    year = int(line1[18:20])
    year += 2000 if year < 57 else 1900
    day = float(line1[20:32])
    epoch = datetime(year, 1, 1, tzinfo=timezone.utc) + timedelta(days=day - 1)

    def exp_field(text: str) -> float:
        text = text.strip()
        if not text:
            return 0.0
        sign = -1.0 if text[0] == "-" else 1.0
        body = text.lstrip("+-")
        mantissa, exponent = body[:-2], body[-2:]
        return sign * float(f"0.{mantissa}") * 10 ** int(exponent)

    intl = line1[9:17].strip()
    intl_year = int(intl[:2]) if intl[:2].isdigit() else 0
    intl_year += 2000 if intl_year < 57 else 1900
    return {
        "OBJECT_NAME": name,
        "OBJECT_ID": f"{intl_year}-{intl[2:5]}{intl[5:]}" if intl else "",
        "EPOCH": epoch.strftime("%Y-%m-%dT%H:%M:%S.%f"),
        "MEAN_MOTION": float(line2[52:63]),
        "ECCENTRICITY": float("0." + line2[26:33].strip()),
        "INCLINATION": float(line2[8:16]),
        "RA_OF_ASC_NODE": float(line2[17:25]),
        "ARG_OF_PERICENTER": float(line2[34:42]),
        "MEAN_ANOMALY": float(line2[43:51]),
        "EPHEMERIS_TYPE": int(line1[62] or 0),
        "CLASSIFICATION_TYPE": line1[7],
        "NORAD_CAT_ID": alpha5_decode(line1[2:7]),
        "ELEMENT_SET_NO": int(line1[64:68] or 0),
        "REV_AT_EPOCH": int(line2[63:68] or 0),
        "BSTAR": exp_field(line1[53:61]),
        "MEAN_MOTION_DOT": float(line1[33:43]),
        "MEAN_MOTION_DDOT": exp_field(line1[44:52]),
    }
