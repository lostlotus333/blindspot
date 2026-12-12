"""Run the audit across library versions in isolated installs and classify the results."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable, Iterable

from ..config import Settings
from ..fixtures import load_fixtures
from ..store import iso_now, read_json, write_json
from .libraries import Library, automated_libraries, get_library

PROBES_DIR = Path(__file__).resolve().parent / "probes"
INSTALL_TIMEOUT_S = 600
PROBE_TIMEOUT_S = 180

Log = Callable[[str], None]


def _noop(_message: str) -> None:
    pass


class InstallError(RuntimeError):
    pass


def _env_dir(settings: Settings, library: Library, version: str) -> Path:
    safe = library.package.replace("/", "_").replace("@", "")
    return settings.envs_dir / library.ecosystem / f"{safe}-{version}"


def _install(settings: Settings, library: Library, version: str, log: Log) -> Path:
    target = _env_dir(settings, library, version)
    marker = target / ".blindspot-installed"
    # The marker alone is not enough: copying a project often drops node_modules but keeps the marker.
    package_dir = (target / "node_modules" / library.package if library.ecosystem == "npm"
                   else target / library.package.replace("-", "_"))
    if marker.exists() and package_dir.exists():
        return target
    if target.exists():
        shutil.rmtree(target)  # remove a half-finished install
    target.mkdir(parents=True)
    log(f"Installing {library.package}=={version} into an isolated folder…")
    if library.ecosystem == "pypi":
        cmd = [sys.executable, "-m", "pip", "install", "--no-deps", "--disable-pip-version-check",
               "--quiet", "--target", str(target), f"{library.package}=={version}"]
    elif library.ecosystem == "npm":
        npm = shutil.which("npm")
        if npm is None:
            raise InstallError("npm is not installed; install Node.js 18+ to audit JavaScript libraries")
        (target / "package.json").write_text('{"name":"blindspot-probe","private":true}', encoding="utf-8")
        cmd = [npm, "install", "--no-save", "--no-audit", "--no-fund", "--silent",
               f"{library.package}@{version}"]
    else:
        raise InstallError(f"{library.display_name} is audited manually")
    try:
        completed = subprocess.run(cmd, cwd=target, capture_output=True, text=True, timeout=INSTALL_TIMEOUT_S)
    except subprocess.TimeoutExpired as exc:
        raise InstallError(f"Install timed out after {INSTALL_TIMEOUT_S}s") from exc
    if completed.returncode != 0:
        shutil.rmtree(target, ignore_errors=True)
        detail = (completed.stderr or completed.stdout).strip().splitlines()[-3:]
        raise InstallError("Install failed: " + " | ".join(detail))
    marker.write_text(iso_now(), encoding="utf-8")
    return target


def _run_probe(settings: Settings, library: Library, install_dir: Path) -> dict[str, Any]:
    if library.ecosystem == "pypi":
        cmd = [sys.executable, str(PROBES_DIR / "probe_python.py"), library.key, str(install_dir),
               str(settings.fixtures_path)]
    else:
        node = shutil.which("node")
        if node is None:
            raise InstallError("node is not installed")
        cmd = [node, str(PROBES_DIR / "probe_js.mjs"), str(install_dir), str(settings.fixtures_path)]
    try:
        completed = subprocess.run(cmd, capture_output=True, text=True, timeout=PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        return {"fatal": f"Probe timed out after {PROBE_TIMEOUT_S}s"}
    lines = [line for line in completed.stdout.strip().splitlines() if line.startswith("{")]
    if not lines:
        return {"fatal": f"Probe produced no JSON (exit {completed.returncode}): {completed.stderr[-500:]}"}
    try:
        return json.loads(lines[-1])
    except json.JSONDecodeError:
        return {"fatal": "Probe output was not valid JSON"}


def classify_check(observation: dict[str, Any] | None, expected_satnum: int, tolerance_km: float,
                   expected_raw_id: str | None = None) -> str:
    """Turn raw observations into one label.

    pass        correct catalog number and orbit
    raw_id      orbit correct, but the catalog number is left as the undecoded Alpha-5 string
    wrong_id    parsed without error, but reports a different catalog number (silent failure)
    bad_orbit   catalog number fine, but propagation errors or lands too far from the reference
    crash       raised an exception
    unsupported the input format is not supported at all
    """
    if not observation or observation.get("supported") is False:
        return "unsupported"
    if observation.get("exception"):
        return "crash"
    error_km = observation.get("position_error_km")
    orbit_ok = not observation.get("error_code") and error_km is not None and error_km <= tolerance_km
    satnum = observation.get("satnum")
    if isinstance(satnum, str) and expected_raw_id and satnum.strip().upper() == expected_raw_id.upper():
        return "raw_id" if orbit_ok else "bad_orbit"
    if not isinstance(satnum, (int, float)) or int(satnum) != expected_satnum:
        return "wrong_id"
    return "pass" if orbit_ok else "bad_orbit"


def classify_run(report: dict[str, Any], fixtures: dict[str, Any]) -> dict[str, Any]:
    tolerance = float(fixtures.get("position_tolerance_km", 5.0))
    checks = report["checks"]
    target_number = fixtures["target"]["catalog_number"]
    raw_id = fixtures["target"]["tle"][0][2:7]
    control = classify_check(checks.get("control"), fixtures["control"]["catalog_number"], tolerance)
    alpha5 = classify_check(checks.get("alpha5"), target_number, tolerance, expected_raw_id=raw_id)
    omm = classify_check(checks.get("omm"), target_number, tolerance)
    stale_warns = any(bool((checks.get(name) or {}).get("stale_warned")) for name in ("control", "alpha5"))

    if control != "pass":
        verdict = "harness_error"
        summary = "Control object failed, so this result cannot be trusted. Check the install."
    elif alpha5 == "pass":
        verdict = "sees"
        summary = "Loads six-digit objects from Alpha-5 TLEs with the correct catalog number"
    elif omm == "pass":
        verdict = "sees"
        summary = ("Loads six-digit objects via OMM; Alpha-5 TLEs keep the raw ID "
                   f"'{raw_id}', so apps must decode it" if alpha5 == "raw_id"
                   else "Loads six-digit objects via OMM only")
    elif alpha5 == "raw_id":
        verdict = "partial"
        summary = (f"Orbit is correct, but the catalog number stays as '{raw_id}'. "
                   "Lookups by number break, and there is no OMM support")
    else:
        verdict = "blind"
        silent = alpha5 in ("wrong_id", "bad_orbit")
        summary = ("Fails silently: no error, but the catalog number or orbit is wrong"
                   if silent else "Cannot load six-digit objects")
    return {
        "control": control, "alpha5": alpha5, "omm": omm, "stale_warning": stale_warns,
        "silent_failure": alpha5 in ("wrong_id", "bad_orbit"),
        "verdict": verdict, "summary": summary,
        "alpha5_satnum_seen": (checks.get("alpha5") or {}).get("satnum"),
        "alpha5_error_km": (checks.get("alpha5") or {}).get("position_error_km"),
    }


def run_audit(settings: Settings, library_keys: Iterable[str] | None = None,
              versions: dict[str, list[str]] | None = None, log: Log = _noop,
              save: bool = True) -> dict[str, Any]:
    fixtures = load_fixtures(settings)
    libraries = [get_library(key) for key in library_keys] if library_keys else automated_libraries()
    runs = []
    for library in libraries:
        if library.ecosystem == "manual":
            continue
        for version in (versions or {}).get(library.key) or library.versions:
            run: dict[str, Any] = {"library": library.key, "display_name": library.display_name,
                                   "ecosystem": library.ecosystem, "version": version}
            try:
                install_dir = _install(settings, library, version, log)
                log(f"Probing {library.display_name} {version}…")
                report = _run_probe(settings, library, install_dir)
                if "fatal" in report:
                    run.update(status="probe_failed", error=report["fatal"])
                else:
                    run.update(status="ok", versions=report.get("versions", {}),
                               result=classify_run(report, fixtures), raw=report["checks"])
            except InstallError as exc:
                run.update(status="install_failed", error=str(exc))
            log(f"{library.display_name} {version}: "
                f"{run.get('result', {}).get('verdict', run['status'])}")
            runs.append(run)

    result = {
        "generated_at": iso_now(),
        "target": {key: fixtures["target"][key] for key in ("catalog_number", "name", "epoch")},
        "target_tle": fixtures["target"]["tle"],
        "control": {key: fixtures["control"][key] for key in ("catalog_number", "name")},
        "runs": runs,
        "environment": {"python": sys.version.split()[0], "node": _node_version()},
    }
    if save:
        write_json(settings.results_dir / "audit.json", result)
    return result


def _node_version() -> str | None:
    node = shutil.which("node")
    if node is None:
        return None
    try:
        return subprocess.run([node, "--version"], capture_output=True, text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return None


def load_audit(settings: Settings) -> dict[str, Any] | None:
    return read_json(settings.results_dir / "audit.json")
