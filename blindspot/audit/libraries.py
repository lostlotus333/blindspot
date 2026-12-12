"""Registry of the orbit libraries Blindspot audits and scores."""

from __future__ import annotations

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
        notes="Parses TLEs through python-sgp4, so its result also depends on the installed sgp4.",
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


def get_library(key: str) -> Library:
    for library in LIBRARIES:
        if library.key == key:
            return library
    raise KeyError(f"Unknown library {key!r}. Known: {', '.join(lib.key for lib in LIBRARIES)}")


def automated_libraries() -> list[Library]:
    return [lib for lib in LIBRARIES if lib.ecosystem in ("pypi", "npm")]
