# Blindspot

> **After the headlines.** On 11 July 2026, satellite #100000 (SARAMAGO, a Portuguese payload launched 30 March 2026) became the first catalogued object whose number no longer fits the five-digit field of the TLE format that public satellite tracking has used since the 1960s. Blindspot measures what open-source orbit software still cannot see, tests which library versions fail and how, and shows where stale orbit data makes an antenna miss.

## Screenshots

![Interactive sky map with SARAMAGO (#100000) selected](docs/screenshots/sky-map.png)

| Legacy view: what a TLE-only tool sees | First-visit intro |
|---|---|
| ![Legacy view: the six-digit satellites vanish](docs/screenshots/legacy-view.png) | ![Intro step 3: the sixth digit doesn't fit](docs/screenshots/intro.png) |
| **Counter** | **Library audit** |
| ![Blindspot Counter](docs/screenshots/counter.png) | ![Library audit version matrix](docs/screenshots/audit.png) |
| **Scorecard** | **Pointing check** |
| ![After the headlines scorecard](docs/screenshots/scorecard.png) | ![Pointing check for satellite 100000](docs/screenshots/pointing-check.png) |

Captured from live data on 12 Dec 2026. The dashboard also works on phones ([mobile view](docs/screenshots/mobile.png)).

## What it does

| Feature | What you get |
|---|---|
| **Guided intro** | A four-step, skippable explanation shown on the first visit (replay it with "What is this?"): what a catalog number is, the five-character TLE slot, the 99,999 → 100000 overflow and Alpha-5, and the share of satellites affected, using live numbers. |
| **Interactive sky map** | Every active six-digit satellite plus a sample of 600 older ones, on their real orbits (from today's OMM data, animated with two-body physics). Drag, zoom, search, or click any dot to see its catalog number in five slots, its Alpha-5 form, live altitude and position, orbit facts, and how each audited library version reads it. **Legacy view** makes the six-digit satellites disappear, as they do in TLE-only tools. |
| **1. Blindspot Counter** | How many objects in orbit have six-digit catalog numbers (invisible to TLE-only software), how many are active payloads, and how fast the number grows. Source: CelesTrak SATCAT + GP data. |
| **2. Library audit** | The same real six-digit satellite fed to each library *version* as an Alpha-5 TLE and as OMM JSON, compared with a reference orbit. A five-digit control object validates the harness. Each version runs in its own isolated install. Hand-tested tools (e.g. Gpredict) can be recorded with evidence. |
| **3. "After the headlines" scorecard** | For each library: ready before the headline, fixed after it, fix waiting, or not started. Combines audit results, PyPI/npm/GitHub release dates, related GitHub issues/PRs, and download counts. |
| **4. Honest pointing check** | The next pass over your station, plus how far the antenna may be mis-pointed because the data has aged, compared with your antenna's beamwidth. |
| **Dashboard + offline export** | A web UI for everything above, and a self-contained `docs/index.html` snapshot that works with no server or network. |

## What the audit found during development (re-run to confirm on your machine)

- **python-sgp4 ≤ 2.13 fails silently.** It parses the Alpha-5 TLE without any error, but reports the satellite as **#0**. Alpha-5 decoding arrived in **2.14** (Dec 2020); 2.13 can already load the object through OMM. Any project pinned below 2.14 silently mislabels every new object.
- **satellite.js (4.1.4 → 7.2.0)** propagates Alpha-5 TLEs correctly but leaves the catalog number as the string `"A0000"`, so lookups by number break. OMM input (`json2satrec`) works from 6.0.0.
- **Skyfield** inherits python-sgp4's behaviour; 1.48+ passes when paired with a current sgp4.
- **None of the tested versions warns** when you propagate 30-day-old orbit data.
- **Gpredict:** an Alpha-5 parser was merged (PR #446, 14 Nov 2026) *after* the latest release (2.7, 1 Nov 2026), so the fix is not in any release yet. The scorecard flags this as "Fix merged, not released". Gpredict is a desktop app and can't be probed automatically; how 2.7 actually behaves needs a hand test (see below).

The latest releases of the major libraries were mostly fixed *before* the headline. What remains unsolved: older pinned versions, raw IDs that apps must decode themselves, no warnings about stale data, and untested desktop tools.

## Setup

Requirements: **Python 3.12+** (the pinned numpy 2.5 needs it). **Node.js 18+** and npm are needed only for the satellite.js audit.

```bash
git clone https://github.com/lostlotus333/blindspot.git
cd blindspot
python3 -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                 # optional; then edit and: set -a; source .env; set +a
```

## Run

```bash
python -m blindspot census           # downloads CelesTrak data (cached 2 h), prints the counter, builds the sky map
python -m blindspot audit            # first run installs ~11 library versions in data/envs (a few minutes)
python -m blindspot scorecard        # GitHub/PyPI/npm lookups (set GITHUB_TOKEN to avoid rate limits)
python -m blindspot serve            # dashboard on http://127.0.0.1:8000
python -m blindspot export           # writes docs/index.html (offline snapshot)
```

Other commands:

```bash
# Next pass + pointing error for a 3° dish (use your station's coordinates)
python -m blindspot pass --catnr 100000 --lat 51.4778 --lon -0.0015 --alt 45 --beam 3

# Audit specific versions (for example, to narrow down when a fix landed)
python -m blindspot audit --library sgp4 --versions 2.13,2.14 --no-save

# Use a different six-digit satellite as the test object
python -m blindspot audit --target 100120 --rebuild-fixtures

# Record a hand test (Gpredict etc.): import the TLE shown in the audit, then record what happened
python -m blindspot record-manual --tool Gpredict --version 2.3 --alpha5 wrong_id \
    --omm unsupported --stale-warning no --evidence https://link-to-your-screenshot

./demo.sh                            # scripted, offline demo (bash; on Windows use Git Bash or WSL)
pytest                               # 55 tests
```

### Environment variables (all optional)

| Variable | Default | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | — | Raises GitHub API limits; needed for reliable issue/PR search |
| `BLINDSPOT_DATA_DIR` | `./data` | Downloads, isolated installs, results |
| `BLINDSPOT_CACHE_HOURS` | `2` | Minimum hours between CelesTrak downloads |
| `BLINDSPOT_CONTACT` | `https://github.com/` | Contact URL in the User-Agent |
| `BLINDSPOT_HTTP_TIMEOUT` | `60` | HTTP timeout (seconds) |

## How it works

```
CelesTrak SATCAT + GP (OMM JSON) ──► data/raw (cached, polite)
            │
            ├─► census.py ───────────────► results/census.json (+ history)
            ├─► sky.py ──────────────────► results/sky.json (orbital elements for the map)
            ├─► fixtures.py: real 6-digit object → Alpha-5 TLE + OMM + reference positions
            │        └─► audit/matrix.py ─► isolated install per version (pip --target / npm)
            │                 └─► probes/probe_python.py, probe_js.mjs (subprocess) ─► results/audit.json
            ├─► scorecard.py (PyPI, npm, GitHub) ─► results/scorecard.json
            └─► passcheck.py (Skyfield) ─► /api/pass
server.py (FastAPI) ─► web/ (dashboard)      export.py ─► docs/index.html (offline)
```

- **Reference orbit:** built directly from OMM fields with `sgp4.omm`, so no TLE text is involved; the audit compares each library's result against it at epoch + 60 min (tolerance 5 km).
- **Sky map:** positions are computed in the browser from each object's mean elements with Kepler's equation (no drag or J2), so they drift from SGP4 over days. It's for showing the gap, not for pointing; the pointing check uses Skyfield/SGP4.
- **Classifications:** `pass`, `raw_id` (orbit fine, ID left as `A0000`), `wrong_id` (no error but wrong number: a silent failure), `bad_orbit`, `crash`, `unsupported`.
- **Pointing error model:** ~1 km at epoch plus 1/2/3 km per day (low/nominal/high), the commonly cited SGP4/TLE accuracy for low Earth orbit. It's an estimate, not a measurement, and is invalid for manoeuvring satellites.

## Limits (read before quoting numbers)

- This fixes a tracking-software failure. Many early CubeSat losses are hardware failures, and serious operators receive conjunction warnings through Space-Track, not public TLEs. **This is not a collision-avoidance tool.**
- "Fixed since" is the earliest *tested* version that passes. Add versions to narrow it down.
- The audit covers open-source libraries only. Commercial trackers were not tested.
- The pointing error model is literature-based, not fitted to this satellite.

## Who else is working on this

Each item below was checked against GitHub, npm or CelesTrak on 12 Dec 2026 (the scorecard re-checks the GitHub items on every refresh).

- **Gpredict:** [PR #446](https://github.com/csete/gpredict/pull/446) "Parse Alpha-5 NORAD catalog numbers in TLE data", merged 14 Nov 2026; not yet in a release.
- **satellite.js:** [PR #187](https://github.com/shashwatak/satellite-js/pull/187) added `alpha5ToNumber` (merged 28 Sep 2026, after the headline); it ships in 7.2.0. OMM input (`json2satrec`) has existed since 6.0.0.
- **python-sgp4:** open PRs [#170](https://github.com/brandon-rhodes/python-sgp4/pull/170) (OMM catalog numbers beyond the Alpha-5 range) and [#180](https://github.com/brandon-rhodes/python-sgp4/pull/180) (skip I and O when *encoding* Alpha-5).
- **[`alpha5`](https://www.npmjs.com/package/alpha5) on npm:** a standalone Alpha-5 encoder/decoder, first published 19 May 2026.
- **CelesTrak** publishes every object as OMM JSON, which Blindspot uses as its reference input.

## Tools used

Built during the hackathon with AI assistance (Anthropic's Claude) for planning and code. Data: CelesTrak, PyPI, npm, GitHub.
