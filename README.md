# Blindspot

[![tests](https://github.com/lostlotus333/blindspot/actions/workflows/tests.yml/badge.svg)](https://github.com/lostlotus333/blindspot/actions/workflows/tests.yml) ![license: MIT](https://img.shields.io/badge/license-MIT-blue)

> **After the headlines.** The five-digit catalog sequence ended at 69,999 (70000–99999 are reserved for temporary analyst IDs), so on 11 July 2026 the catalog jumped straight to **#100000**: SARAMAGO, a Portuguese payload. It was the first object whose number no longer fits the five-character field of the TLE format that public satellite tracking has used since the 1960s. CelesTrak now publishes six-digit objects only as OMM (JSON, XML, CSV, KVN), never as TLE. Blindspot measures what open-source orbit software still cannot see, tests which library versions fail and how, and shows where stale orbit data makes an antenna miss.
>
> **Key numbers** (CelesTrak data of 12 Dec 2026): **1,357** objects in orbit now have six-digit numbers (3.94% of 34,426), **1,192** of the 16,963 active satellites (7.0%), and about **75 more every week**. **174** public GitHub projects still pin an affected version: 13 on an sgp4 that silently mislabels them, 161 on a satellite.js that can't read OMM.
>
> **Live site:** https://lostlotus333.github.io/blindspot/ (opens in any browser, no install)

## Screenshots

| Entry screen | What is Blindspot? |
|---|---|
| ![Galaxy entry screen with the Enter button](docs/screenshots/gate.png) | ![Intro popup explaining the five-digit overflow](docs/screenshots/intro.png) |

![1,192 satellites can't be seen by older tracking software](docs/screenshots/hero.png)

| A satellite selected | What older software sees |
|---|---|
| ![SARAMAGO selected: the new and old formats side by side](docs/screenshots/selected.png) | ![Legacy view: the six-digit satellites vanish](docs/screenshots/legacy-view.png) |
| **How it works** | **The evidence** |
| ![The problem, in three beats](docs/screenshots/how-it-works.png) | ![Counts five months after the headline](docs/screenshots/evidence.png) |
| **Which free tools can read it?** | **What's still unsolved** |
| ![Tools table](docs/screenshots/tools.png) | ![Unsolved items](docs/screenshots/unsolved.png) |
| **Is your project blind?** | |
| ![Dependency checker results](docs/screenshots/checker.png) | |
| **Will my dish miss?** (3° dish, 30-day-old data) | **Phone** |
| ![Sky plot and close-up of a pass with stale data](docs/screenshots/pointing-check.png) | ![Mobile view](docs/screenshots/mobile.png) |

Captured from live data on 13 Dec 2026.


## What it does

A galaxy entry screen with an **Enter** button opens a short popup explaining the problem (shown once per browser session; reopen it from **About → Show the intro again**, skip both with `?skipintro`). Seven navbar items each open their own page, with its own link, so the browser's back and forward buttons work. Old links such as `#how`, `#limits`, `#check` and `#dish` still work: they open the page that now holds that section and scroll to it.

| Page | What you get |
|---|---|
| **Explore** (the globe) | The whole Earth, beside the headline on desktop and above it on phones. Every satellite in CelesTrak's active list (16,963), drawn to scale on a turning planet; the 1,192 with six-digit numbers (7.0%) are pink. A prompt says what to do next, and the line under the globe reads: "Number 100,000 was catalogued in July. Tools that never updated can't see it, or any satellite that came after it." **Search** takes a catalog number (`25544`, `100000`; a zero-padded TLE field such as `00005` means #5), an Alpha-5 ID (`A0000`), a COSPAR ID (`1998-067A`, `98067A`, or a launch such as `2026-067`), a pasted TLE line, or a name, and explains misses (analyst range 70000–99999, numbers too big for Alpha-5, I and O not used in Alpha-5). The panel shows the number in both formats, then **both its TLE and its OMM record, each with a Copy button**, a bookmark button, and its orbit and live position. Three views switch the globe between **All**, **Six-digit only** and **As older software sees it** (the pink dots vanish). |
| **Evidence** | Counts (1,357 six-digit objects in orbit, about 1 in 25; +75 a week; highest number), with a footnote reconciling the globe's 1,192 active satellites with the census's 1,187 payloads (5 docked to a station, 1 rocket body, 1 not in the active list). A tools table (can it read the number, does it use OMM, does it warn about old data, fixed yet), the "No error. Wrong satellite." callout, the full version matrix, hand-tested tools with screenshot evidence, what's still unsolved, why it matters, the GitHub **pin scan**, **Here's the maths** (weekly downloads → pinned projects → objects affected, stopping where measurement stops), the per-library scorecard, a timeline, and who else is working on this (including how Blindspot differs from gpconf). |
| **Tools** | **Is your project blind?** checks a pasted `requirements.txt`, `pyproject.toml` (PEP 621 and Poetry) or `package.json` in the browser. **Will my dish miss?** finds the next pass over a real SatNOGS station on a polar sky plot, with antenna presets (default 3° dish); a **0–30 day data-age slider** (starting at 30 days) recomputes the verdict, and a close-up drawn to scale shows the beam, the error circle and where the satellite really is. |
| **Limits** | Jumps straight to **What this can't do** on the About page, with next steps below it. |
| **Bookmarks** | Satellites you saved from the globe panel, kept in this browser (`localStorage`). Each card shows both IDs, its type, owner, launch and data dates, and has Show on the globe, Copy TLE, Copy OMM and Remove. Copy all as OMM JSON and Remove all act on the whole list. Saved satellites get a thin white ring on the globe, and the navbar shows how many you have. |
| **Glossary** | 23 terms (TLE, OMM, Alpha-5, catalog number, analyst IDs, COSPAR ID, epoch, inclination, eccentricity, mean motion, beamwidth, elevation and more) in plain English, with a filter. **Learner mode** (the switch in the navbar, on by default and remembered) makes every dotted term on the site explain itself on hover, keyboard focus or tap; switched off, terms read as plain text. |
| **About** | How it works (catalog number → five slots → 100000 doesn't fit, with the overflow animation and a "type any catalog number" widget), **What this can't do**, next steps, how it was built, the age of every data source, a GitHub link, and a button to show the intro again. |

Every panel shows how old its data is (amber after 24 h, red when a download failed and an older copy is in use). `python -m blindspot export` writes a self-contained `docs/index.html` snapshot that works with no server or network, including a pre-computed pass.

For a complete walkthrough of every part of the project and the manual steps before a presentation, see [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md).

## What the audit found during development (re-run to confirm on your machine)

- **python-sgp4 ≤ 2.13 fails silently.** It parses the Alpha-5 TLE without any error, but reports the satellite as **#0**. Alpha-5 decoding arrived in **2.14** (Dec 2020); 2.13 can already load the object through OMM. Any project pinned below 2.14 silently mislabels every new object.
- **satellite.js (4.1.4 → 7.2.0)** is "partly" fixed in every version: it propagates Alpha-5 TLEs correctly but leaves the catalog number as the string `"A0000"`, so lookups by number break. OMM input (`json2satrec`) works from 6.0.0.
- **python-sgp4 2.13** reads OMM correctly, so it is "partly" fixed: only its Alpha-5 TLE path is wrong.
- **Skyfield** parses TLEs through python-sgp4. The audit installs each Skyfield version with the newest sgp4 released before it (1.48 → sgp4 2.23), so it reflects a real install of the time; both tested versions pass.
- **None of the tested versions warns** when you propagate 30-day-old orbit data.
- **Gpredict:** an Alpha-5 parser was merged (PR #446, 14 Nov 2026) *after* the latest release (2.7, 1 Nov 2026), so the fix is not in any release yet. The scorecard flags this as "Fix merged, not released". Gpredict is a desktop app and can't be probed automatically; Hand test of 2.7 (13 Dec 2026): importing SARAMAGO's Alpha-5 TLE with "Add new satellites" on reports 0 updated, **1 skipped**, 0 new, with no error; the ISS TLE in the same format updates normally. Screenshot: [docs/evidence/gpredict-2.7.png](docs/evidence/gpredict-2.7.png).

The latest releases of the major libraries were mostly fixed *before* the headline. What remains unsolved: older pinned versions, raw IDs that apps must decode themselves, no warnings about stale data, and untested desktop tools.

## Setup

Requirements: **Python 3.12+** (the pinned numpy 2.5 needs it). **Node.js 18+** and npm are needed only for the satellite.js audit.

```bash
git clone https://github.com/lostlotus333/blindspot.git
cd blindspot
python3 -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt   # or requirements.txt without pytest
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
python -m blindspot pass --catnr 100000 --lat 41.7 --lon -111.8 --alt 1382 --beam 3

# Audit specific versions (for example, to narrow down when a fix landed)
python -m blindspot audit --library sgp4 --versions 2.13,2.14 --no-save

# Use a different six-digit satellite as the test object
python -m blindspot audit --target 100120 --rebuild-fixtures

# Count public repos pinned to broken versions (needs GITHUB_TOKEN; ~2 min)
python -m blindspot pinscan

# Record a hand test (Gpredict etc.): import the TLE shown in the audit, then record what happened
python -m blindspot record-manual --tool Gpredict --version 2.7 --alpha5 <result> \
    --omm unsupported --stale-warning no --evidence-file shot.png   # copied to docs/evidence/

./demo.sh                            # scripted, offline demo (bash)
./demo.ps1                           # same demo in Windows PowerShell
pytest                               # 89 tests (CI runs them on every push)
```

### Environment variables (all optional)

| Variable | Default | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | — | Raises GitHub API limits; required for the pin scan (code search) |
| `BLINDSPOT_READ_ONLY` | off | `1` turns off every download, re-test and edit (for a hosted demo) |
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
- The pointing error model is literature-based, not fitted to this satellite, and only applies to low orbits (mean motion ≥ 11 rev/day); for others the check gives no verdict.
- The pin scan is a lower bound: GitHub code search is approximate and returns at most 1,000 files per query; forks are excluded.

## Who else is working on this

Checked on 12–13 Dec 2026.

- **[gpconf](https://generalperturbations.com/)** (Apache-2.0): an independent conformance corpus for TLE/OMM parsers, announced on the [Libre Space forum](https://community.libre.space/t/the-catalog-passed-99-999-in-july-a-test-corpus-for-tle-omm-parsers/15354) on 22 Sep 2026, with findings reported upstream to eight libraries. It goes deeper per parser than Blindspot. Blindspot covers the parts it doesn't: counting affected objects, following each library across released versions, real-world pins, and the antenna consequence. If you maintain a parser, use gpconf.
- **Gpredict:** [PR #446](https://github.com/csete/gpredict/pull/446), Alpha-5 parsing, merged 14 Nov 2026; not yet in a release.
- **satellite.js:** [PR #187](https://github.com/shashwatak/satellite-js/pull/187) added `alpha5ToNumber` (merged 28 Sep 2026); the catalog number is still returned as text by default.
- **python-sgp4:** open PRs [#170](https://github.com/brandon-rhodes/python-sgp4/pull/170) and [#180](https://github.com/brandon-rhodes/python-sgp4/pull/180).
- **SatNOGS DB** [switched to OMM](https://community.libre.space/t/satnogs-db-release-1-79-1-80-1-81/15669) on 18 Nov 2026 and serves placeholder TLEs for tools without Alpha-5.
- **[`alpha5`](https://www.npmjs.com/package/alpha5)** on npm, and **CelesTrak**, which publishes every object as OMM.

## Sources

- [AMSAT-SM repost of the ANS bulletin on six-digit numbers](https://www.amsat.se/2026/07/20/satellite-kepler-reaches-six-digit-numbers/) (20 Jul 2026)
- [Jonathan's Space Report No. 858](https://www.planet4589.org/space/jsr/back/news.858.txt): "TLE format expired (sort of)" (1 Aug 2026)
- [The Space Review](https://thespacereview.com/article/3047/1): 18% of 178 CubeSats dead on arrival
- [SatNOGS network](https://network.satnogs.org/stations/): 313 stations online, counted via its API on 12 Dec 2026
- [CelesTrak GP data formats](https://celestrak.org/NORAD/documentation/gp-data-formats.php)

## Tools used

We wrote the base code and handled all research, content, and testing ourselves, using AI assistance to help extend and audit the build. Every number here comes from a re-runnable script in this repo, with sources linked for every outside claim. Data: CelesTrak, PyPI, npm, GitHub.
