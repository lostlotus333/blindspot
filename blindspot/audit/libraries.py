"""Registry of the orbit libraries Blindspot audits and scores."""

from __future__ import annotations

import re
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Library:
    key: str
    display_name: str
    ecosystem: str            # "pypi" | "npm" | "manual"
    package: str
    repo: str                 # GitHub "owner/name"
    versions: tuple[str, ...] = field(default_factory=tuple)
    notes: str = ""
    # A library that parses TLEs through another package is tested with that package's version from the
    # same era (the newest release published before this library's release), not whatever the host has.
    paired_with: str | None = None


LIBRARIES: tuple[Library, ...] = (
    Library(
        key="sgp4", display_name="python-sgp4", ecosystem="pypi", package="sgp4",
        repo="brandon-rhodes/python-sgp4",
        versions=("2.12", "2.13", "2.14", "2.20", "2.27"),
        notes="Reference SGP4 implementation for Python; Skyfield and many tools build on it.",
    ),
    Library(
        key="skyfield", display_name="Skyfield", ecosystem="pypi", package="skyfield",
        repo="skyfielders/python-skyfield",
        versions=("1.48", "1.55"),
        notes=("Parses TLEs through python-sgp4, so its result is python-sgp4's. Each Skyfield version is tested "
               "with the newest sgp4 released before it."),
        paired_with="sgp4",
    ),
    Library(
        key="satellite.js", display_name="satellite.js", ecosystem="npm", package="satellite.js",
        repo="shashwatak/satellite-js",
        versions=("4.1.4", "5.0.0", "6.0.0", "7.2.0"),
        notes="Most-used SGP4 library in JavaScript; propagates Alpha-5 TLEs but leaves the catalog number as the raw string (decode it with alpha5ToNumber in 7.x).",
    ),
    Library(
        key="gpredict", display_name="Gpredict", ecosystem="manual", package="gpredict",
        repo="csete/gpredict",
        notes="Desktop tracker used by radio amateurs; audited by hand (record with `record-manual`).",
    ),
)


def version_key(version: str) -> tuple:
    """Sort key for version strings such as '2.14', '7.2.0' or '1.0b2'."""
    parts = []
    for piece in re.split(r"[.\-+]", version):
        parts.append((0, int(piece), "") if piece.isdigit() else (1, 0, piece))
    return tuple(parts)


def is_final_release(version: str) -> bool:
    return re.fullmatch(r"\d+(?:\.\d+)*", version) is not None


def get_library(key: str) -> Library:
    for library in LIBRARIES:
        if library.key == key:
            return library
    raise KeyError(f"Unknown library {key!r}. Known: {', '.join(lib.key for lib in LIBRARIES)}")


def automated_libraries() -> list[Library]:
    return [lib for lib in LIBRARIES if lib.ecosystem in ("pypi", "npm")]
