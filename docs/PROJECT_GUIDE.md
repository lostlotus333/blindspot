# Blindspot: the complete guide

This document explains every part of Blindspot, from the problem it measures to the last pixel of the dashboard, and lists every step you must do by hand before recording or presenting. Numbers quoted here are from the data committed on 12–13 December 2026; re-running the commands updates them everywhere in the app.

Contents

1. [The core problem and why it matters](#1-the-core-problem-and-why-it-matters)
2. [Architecture and data pipeline](#2-architecture-and-data-pipeline)
3. [Every page, visual and interactive component](#3-every-page-visual-and-interactive-component)
4. [Competitors and evidence](#4-competitors-and-evidence)
5. [Manual setup you must do yourself](#5-manual-setup-you-must-do-yourself)

---

## 1. The core problem and why it matters

### 1.1 Catalog numbers

The US Space Force tracks every object in Earth orbit it can see: working satellites, dead satellites, rocket bodies and debris. Each object gets a **catalog number** (also called the NORAD ID or satellite number), issued in order. The ISS is 25544. Almost all public satellite software uses this number as the object's identity: to look it up, to store it, to schedule an antenna for it and to match orbit data to it.

### 1.2 The TLE format and its five-character field

Public orbit data has been distributed since the 1960s as **TLEs** (two-line element sets): two lines of exactly 69 characters, every field at a fixed column. Characters 3–7 of both lines hold the catalog number:

```
1 25544U 98067A   26346.51…
  ^^^^^
  five characters, no more
```

Five digits allow numbers up to 99999. Because the format is fixed-width, a parser reads "characters 3 to 7" and converts them to a number. There is no room for a sixth digit, and no length field to say the number is longer.

### 1.3 What happened in July 2026

The five-digit sequence ended at **69,999**. Numbers 70000–99999 are reserved for temporary "analyst" IDs (objects that are tracked but not yet identified), so the next permanent number was **100000**. On **11 July 2026** object 100000 was catalogued: **SARAMAGO** (also called Lusíada 3), a Portuguese satellite built by LusoSpace and launched on 30 March 2026. It was the first permanent object whose number cannot be written in the TLE's five characters. From then on, every newly catalogued object has a six-digit number; the catalog's highest number was 101,650 on 12 December 2026, about 75 new six-digit numbers a week.

### 1.4 The Alpha-5 workaround

Space-Track (the official source) adopted **Alpha-5**: the first two digits are replaced by a single letter, so the number still fits five characters.

* Letters: `A B C D E F G H J K L M N P Q R S T U V W X Y Z` (I and O are skipped because they look like 1 and 0).
* A = 10, B = 11, …, Z = 33. The letter stands for the number's first two digits.
* 100000 → `A0000`; 101650 → `A1650`; 339999 → `Z9999`, the largest number Alpha-5 can carry.
* Numbers from 340000 cannot be written as a TLE at all, even with Alpha-5. Numbers from 270000 are another analyst range.

Blindspot implements this exactly in `blindspot/tle.py` (`alpha5_encode`, `alpha5_decode`) and in the browser (`alpha5Encode` in `web/app.js`).

### 1.5 The modern format, and the TLE files that leave the objects out

The same orbit data also exists as **OMM** (Orbit Mean-elements Message), a CCSDS standard published as JSON, XML, CSV or KVN. OMM has a normal integer field for the catalog number, so any size fits. **CelesTrak**, the free source most hobby, student and volunteer software downloads from, publishes six-digit objects only as OMM, never in its TLE files (documented at celestrak.org/NORAD/documentation/gp-data-formats.php). So a tool that reads only CelesTrak TLE files simply never receives these satellites, however modern its parser is.

### 1.6 How software fails

Blindspot's audit feeds every tested library version the same real six-digit satellite, as an Alpha-5 TLE and as OMM, and classifies what happens (`blindspot/audit/matrix.py`, `classify_check`):

| Label | What happened |
|---|---|
| `pass` | Correct catalog number, and the computed position is within 5 km of an independent reference. |
| `raw_id` | The orbit is right, but the catalog number comes back as the undecoded text `"A0000"`. |
| `wrong_id` | It loaded **without any error** but reported a different catalog number. This is the silent failure. |
| `bad_orbit` | The number is fine but the position is wrong or propagation fails. |
| `crash` | It raised an exception: at least the user sees an error. |
| `unsupported` | The input format isn't supported at all (for example no OMM reader). |

What the audit found (11 versions of three libraries):

* **python-sgp4 2.12 and 2.13** load SARAMAGO's Alpha-5 TLE without raising anything and report its catalog number as **0**. Every six-digit satellite gets the same number 0. No exception, no warning, no log message. Version 2.13 can read the satellite correctly from OMM, but most code still loads TLEs.
* **python-sgp4 2.14** (released December 2020) and every later version tested (2.20, 2.27) decode Alpha-5 correctly.
* **Skyfield** reads TLEs through python-sgp4, so its result is python-sgp4's. Each Skyfield version is tested with the sgp4 that was current when it came out (1.48 with sgp4 2.23, 1.55 with sgp4 2.27); both read it correctly.
* **satellite.js** (the most-used JavaScript SGP4 library) 4.1.4, 5.0.0, 6.0.0 and 7.2.0 all compute the right orbit but return the catalog number as the text `"A0000"`. Any code that looks satellites up by number misses them unless it calls the `alpha5ToNumber` helper added in 7.x. OMM input works from 6.0.0.
* **Gpredict**, a desktop app, can't be probed automatically; its Alpha-5 fix (pull request #446) was merged on 14 November 2026, two weeks after the 2.7 release, so no release contains it yet. Our hand test of 2.7 (13 Dec 2026, section 5.6): importing SARAMAGO's Alpha-5 TLE from a local file, with "Add new satellites to local database" switched on, reports 0 updated, **1 skipped**, 0 new, and shows no error, so the satellite is silently left out. The ISS TLE in the same format imports normally (1 updated, 0 skipped), so the Alpha-5 number is what makes the difference.
* **0 of 11** versions warn when the orbit data is 30 days old.

### 1.7 Why "silent" is the dangerous part

A crash is visible: someone notices and upgrades. A wrong number is not. If a program stores satellites in a table keyed by catalog number, every six-digit satellite parsed by sgp4 2.12/2.13 lands on key 0 and overwrites the previous one, so of hundreds of new satellites one survives, under the wrong number, and nothing reports a problem. A scheduler asking "where is 100000 now?" gets "not found". A tool showing a list shows the wrong ID. Old versions stay installable from PyPI forever, and projects that pinned `sgp4==2.12` years ago still install exactly that.

### 1.8 Real-world impact: ground stations and antennas

* **Who is affected:** volunteer ground-station networks (SatNOGS had 313 stations online on 12 December 2026), university CubeSat teams and radio amateurs, who use free software that reads TLEs.
* **When it matters most:** in a new satellite's first days, when teams are trying to find and contact it. The Space Review reported that 18% of 178 CubeSats in a failure database were dead on arrival, never contacted after deployment. Most of those losses were hardware; Blindspot addresses one software failure that hits exactly that window.
* **Stale data:** a tool that can't load fresh data for a six-digit satellite keeps pointing with whatever it last had. SGP4 predictions drift: roughly 1 km of error at the data's epoch, growing about 1–3 km per day in low orbit. Blindspot's dish page turns that into degrees of antenna mis-pointing and compares it with the antenna's beamwidth: with 30-day-old data, SARAMAGO's pass over the Utah station can be about 10° off, which is a clean miss for a 3° dish and marginal even for a 30° Yagi.

---

## 2. Architecture and data pipeline

### 2.1 Technology

* **Back end:** Python 3.12, FastAPI (web API), uvicorn (server), httpx (downloads), sgp4 and Skyfield (orbit maths), numpy. Pinned in `requirements.txt`; `requirements-dev.txt` adds pytest.
* **Front end:** one HTML page, one stylesheet and one script, no framework and no build step. Graphics are drawn with Canvas 2D (globe, starfield, galaxy) and SVG (sky plot, close-up).
* **JavaScript audit:** Node.js 18+ (CI uses 22) runs the satellite.js probes.
* **Data sources:** CelesTrak SATCAT and GP data, PyPI, npm, GitHub. Nothing else.

### 2.2 Folder layout

```
blindspot/            Python package (the engine)
  __main__.py         lets you run `python -m blindspot …`
  cli.py              every command-line command
  config.py           paths, environment variables, constants (headline date, URLs)
  http.py             downloads with an on-disk cache and polite re-fetch interval
  ingest.py           loads SATCAT (CSV) and GP/OMM (JSON); finds one object's orbit
  tle.py              Alpha-5 codec, TLE checksums, epochs, OMM → TLE and TLE → OMM
  reference.py        trusted reference positions straight from OMM numbers (no TLE text)
  fixtures.py         builds the audit's test objects (SARAMAGO and the ISS)
  census.py           counts six-digit objects; history; reconciliation
  sky.py              builds the globe's data file (every active satellite)
  scorecard.py        release history, GitHub issues/PRs, downloads → "fixed yet?"
  pinscan.py          GitHub code search for projects pinned to broken versions
  passcheck.py        next pass over a station + pointing-error model
  jobs.py             background jobs with logs and progress for the dashboard
  server.py           FastAPI app: JSON API + serves the web page
  export.py           writes the offline single-file report
  store.py            JSON read/write helpers and timestamps
  audit/
    libraries.py      the registry of audited libraries and versions
    matrix.py         installs each version in isolation, runs probes, classifies
    manual.py         hand-tested results (Gpredict) and screenshot evidence
    probes/probe_python.py, probes/probe_js.mjs   run inside each isolated install
web/
  index.html          the page structure
  styles.css          the visual design
  app.js              every interactive behaviour
data/
  raw/                downloaded files + cache metadata (not committed)
  envs/               isolated library installs (not committed)
  fixtures.json       the audit's test objects (committed: evidence)
  results/            census.json, census_history.jsonl, sky.json, audit.json, scorecard.json,
                      manual.json, pinscan.json (committed: evidence)
docs/
  index.html          offline snapshot (generated by `export`)
  evidence/           screenshots recorded with `record-manual --evidence-file`
  screenshots/        README images
  PROJECT_GUIDE.md    this file
tests/                89 pytest tests (+ test data)
demo.sh, demo.ps1     scripted terminal demo (macOS/Linux and Windows)
.github/workflows/tests.yml   CI: runs pytest and `node --check web/app.js` on every push
.env.example          optional environment variables
```

### 2.3 Configuration (`config.py`)

All settings come from environment variables; all are optional.

| Variable | Default | Effect |
|---|---|---|
| `GITHUB_TOKEN` | none | Needed for the pin scan (GitHub refuses anonymous code search); raises the GitHub API limit for the scorecard from 60 to 5,000 requests an hour. |
| `BLINDSPOT_DATA_DIR` | `./data` | Where downloads, installs and results live. |
| `BLINDSPOT_CACHE_HOURS` | 2 | Minimum hours between re-downloads of the same CelesTrak file (their usage policy). |
| `BLINDSPOT_CONTACT` | `https://github.com/` | Contact URL placed in the User-Agent header. |
| `BLINDSPOT_HTTP_TIMEOUT` | 60 | Seconds per HTTP request. |
| `BLINDSPOT_READ_ONLY` | off | `1` switches off every dashboard action that downloads, installs or edits. |

Blindspot does not read `.env` files itself: export the variables in your shell (or `source .env` after copying `.env.example`).

### 2.4 Downloads and caching (`http.py`, `ingest.py`)

* `fetch_cached` downloads a URL into `data/raw/<file>` and writes a small metadata file beside it (URL, time fetched). If a copy younger than `BLINDSPOT_CACHE_HOURS` exists it is reused without any request. If a download fails and an older copy exists, the old copy is used and marked **stale**; the dashboard then shows a red "download failed" chip on that data.
* `FetchError` = download failed with no copy available; `NoDataError` = CelesTrak answered "no data" (unknown number).
* Three CelesTrak files are used:
  * `satcat.csv`: the full satellite catalog (every object ever catalogued, with type, owner, launch date, decay date, orbit centre and data status).
  * `gp_active.json`: OMM orbit data for every **active** satellite (16,963 on 12 Dec).
  * `gp_<N>.json`: one object's OMM, fetched on demand for the pass check.
* `find_gp_record(catnr)` looks in the active file first. If the satellite catalog is cached and the number isn't in it, it fails immediately with "No orbit data for #N: that number isn't in the satellite catalog yet." without contacting CelesTrak. Otherwise it fetches that one object. The set of catalogued numbers is cached in memory and re-read only when the file changes.

### 2.5 The census (`census.py`)

Definitions, applied to every SATCAT row:

* **In orbit:** no decay date, and orbit centre empty or `EA` (Earth). Objects docked to a station have the station's number as their orbit centre, so they don't count separately.
* **Tracked:** in orbit and `DATA_STATUS_CODE` empty (codes NCE/NIE/NEA mean no current elements).
* **Six-digit ("blind"):** tracked and catalog number ≥ 100000.
* **Rate:** `(highest number below 270000 − 100000 + 1) ÷ days since 11 July × 7` → new six-digit numbers per week.
* **Active:** from the GP active file: how many of CelesTrak's active satellites have six-digit numbers.

Outputs in `data/results/census.json`:

* `blind_in_orbit` 1,357 of `tracked_in_orbit` 34,426 (`blind_share_pct` 3.94%, about 1 in 25), `blind_by_type` (Payload 1,187, Debris 121, Rocket body 43, Unknown 6)
* `active_payloads_blind` 1,192 of `active_payloads_total` 16,963 (7.0%)
* `assigned_per_week` 75.0, `highest_catalog_number` 101650, `newest_blind_objects` (newest 12)
* `data_sources` (when each file was fetched, and whether it's stale)
* `active_reconciliation`: explains why the globe's 1,192 and the census's 1,187 differ. Of the 1,192 active six-digit satellites, the catalog types 1,191 as payloads and 1 as a rocket body. 5 of those payloads (Soyuz MS-29, Progress MS-35, Crew Dragon 13, Shenzhou-24, Cygnus NG-25) are docked to a space station, so they aren't counted as separate objects in orbit. The census's 1,187 payloads include 1 that isn't in the active list. 1,191 − 5 + 1 = 1,187.

Each run also appends one line to `census_history.jsonl` (duplicates of the same data are skipped), so the counts can be tracked over time.

### 2.6 The globe's data (`sky.py`)

`build_sky` writes `data/results/sky.json` (about 2.3 MB, compact JSON):

* `objects`: full rows (all orbital elements, drag term, epoch, apogee/perigee/period) for every six-digit active satellite plus the ISS and Hubble, enough to rebuild a TLE in the browser.
* `objects_compact`: every other active satellite with only what the globe needs (number, name, COSPAR ID, type, owner, launch date, epoch as Unix seconds, six orbital elements, rounded).
* `counts`: totals for the legend. When served, `library_views` (how each library version read the test object) and `audit_target` are attached from the audit.

### 2.7 The audit (`fixtures.py`, `reference.py`, `audit/`)

1. **Fixtures.** `python -m blindspot fixtures` (or automatically on the first audit) downloads the newest OMM for the **target** (100000, SARAMAGO) and the **control** (25544, ISS). For each it stores the OMM, the TLE rendered from it (`omm_to_tle`, Alpha-5 for the target), a **check time** 60 minutes after the data's epoch and a **stale time** 30 days after, and **reference positions** at both times computed directly from the OMM numbers with sgp4's OMM initializer (no TLE text involved, so the reference can't be fooled by the bug being tested). Tolerance: 5 km.
2. **Isolated installs.** For each library version in `audit/libraries.py`, `matrix.py` installs exactly that version into its own folder under `data/envs/` (`pip install --no-deps --target …` for Python, `npm install` in a private folder for JavaScript). Skyfield is paired with the newest sgp4 released before that Skyfield release, found from PyPI upload dates. Installs are reused on later runs.
3. **Probes.** A separate process runs `probe_python.py` or `probe_js.mjs` against that folder. The probe imports nothing from Blindspot. It loads the control TLE, the target's Alpha-5 TLE and the target's OMM, records the catalog number the library reports, propagates to the check time and measures the distance from the reference, then propagates to the stale time while capturing warnings, log messages and `console.warn` output to see whether the library warns about old data.
4. **Classification** (`classify_run`): if the control (ISS) fails, the run is a `harness_error` and can't be trusted. Otherwise: `sees` if the Alpha-5 TLE passes; `partial` if only OMM passes or the TLE gives a raw ID; `blind` otherwise. `silent_failure` is set for `wrong_id` and `bad_orbit`.
5. Results go to `data/results/audit.json` with the target's TLE, environment versions (Python, Node) and the raw observations, so `reclassify` can re-derive verdicts if the rules change.

The dashboard can re-run the audit for any target from 100000 to 339999 that CelesTrak has data for.

### 2.8 Hand-tested tools (`audit/manual.py`)

Desktop apps such as Gpredict are tested by a person. `python -m blindspot record-manual` stores one entry per tool and version in `data/results/manual.json`: Alpha-5 outcome, OMM outcome, whether it warned about stale data, notes and evidence. Evidence is either a URL (`--evidence`) or a screenshot (`--evidence-file shot.png`), which is copied into `docs/evidence/<tool>-<version>.png` and stored as the relative path `evidence/<file>`. That relative path works in both modes: the server serves `docs/evidence` at `/evidence`, and the offline report sits in `docs/` next to the `evidence/` folder. The verdict is derived: `sees` if Alpha-5 passed, `partial` if anything passed or the ID came back raw, otherwise `blind`.

### 2.9 The scorecard (`scorecard.py`)

For each library it combines:

* **Release history** from PyPI or npm (dates of every release).
* **Audit results:** first tested version that passes, versions that fail silently or return raw IDs.
* **GitHub issues and pull requests** found with the search `alpha5 OR alpha-5 OR OMM OR "six-digit" OR "6-digit"`, then filtered: only items whose text is about catalog numbers count as work on the fix; items that only mention OMM are shown as "possibly related" and never counted. A file `related_overrides.json` can exclude false matches by hand.
* **Reach:** weekly downloads (PyPI/npm) and GitHub stars.

`decide_status` picks one status, in this order: `fixed_before_headline` / `fixed_after_headline` (a tested version passes; compared with 11 July 2026 by its release date); `partial`; `fixed` (from a hand test); `fix_released` / `fix_merged` (a merged fix PR, and whether any release came after it); `fix_pending` (open PR); `not_started`; `unknown`. Results: python-sgp4 and Skyfield "latest release fixed before the headline", satellite.js "partly fixed", Gpredict "fix merged, not released". Errors from GitHub/PyPI are turned into short messages shown on the card.

### 2.10 The pin scan (`pinscan.py`)

* Two searches through GitHub's code-search API (needs `GITHUB_TOKEN`):
  * `"sgp4==" filename:requirements.txt` and lines matching `sgp4==X`, flagged if X < 2.14;
  * `"satellite.js" filename:package.json` and the `"satellite.js": "spec"` entry, flagged if every version the spec allows is below 6.0.0 (it understands exact versions, `^`, `~` and `x` ranges).
* Up to 5 pages of 100 files per search, 6.5 seconds apart (GitHub allows 10 code searches a minute), so a run takes about 2 minutes. Forks are excluded and each repository counts once.
* Output `data/results/pinscan.json`: per target, files GitHub said match, files scanned, repositories pinned below the fixed version, and up to 12 examples with links.
* It is a **lower bound**: GitHub code search is approximate, returns at most 1,000 files per query, and can't see private code or lock files that aren't named `requirements.txt`/`package.json`.

### 2.11 The pass check (`passcheck.py`)

* Input: catalog number, station latitude/longitude/altitude, beamwidth, minimum elevation, search window (1–240 h).
* Uses Skyfield's `find_events` on the newest orbit data to find rise, culmination and set above the minimum elevation, and samples 60 points of altitude/azimuth/range along the pass (plus 90 s margins).
* **Error model** (stated in the output): 1 km at epoch plus 1, 2 or 3 km per day (low, nominal, high). The verdict uses the high case. It's only applied in low Earth orbit (mean motion ≥ 11 revolutions a day); above that the page says the model doesn't apply.
* **Pointing error** = atan2(position error, range at the highest point).
* **Verdict:** `on_target` if error ≤ beam/4, `marginal` if ≤ beam/2 (still inside the beam), `likely_miss` if larger.
* Also reports the actual age of the data, and special cases: never rises in the window, or stays up the whole time.

### 2.12 Background jobs (`jobs.py`)

Long dashboard actions (download catalog, re-run audit, scorecard, pin scan) run in a background thread. Each job keeps up to 200 log lines and a progress counter; the page polls `/api/jobs/<id>` once a second and shows a progress bar with a time estimate. The last 20 jobs are kept.

### 2.13 The server (`server.py`)

| Endpoint | Purpose |
|---|---|
| `GET /` and `/static/*` | the dashboard |
| `GET /evidence/*` | hand-test screenshots from `docs/evidence` |
| `GET /api/status` | which result files exist, whether a GitHub token is set, read-only mode |
| `GET /api/census`, `POST /api/census/refresh` | census (refresh re-downloads, respecting the cache) |
| `GET /api/sky` | the globe's data with audit views attached |
| `GET /api/audit`, `POST /api/audit/run` | audit results; re-run with `{"target": N}` |
| `GET /api/scorecard`, `POST /api/scorecard/refresh` | scorecard |
| `GET /api/pinscan`, `POST /api/pinscan/run` | pin scan |
| `GET/POST/DELETE /api/manual` | hand-tested results |
| `GET /api/jobs/{id}` | job progress |
| `GET /api/pass?catnr&lat&lon&alt&beam&min_el&hours&start` | pass check; 404 "No orbit data for #N", 503 when CelesTrak is unreachable, 422 for invalid input |

Middleware rejects every write when `BLINDSPOT_READ_ONLY` is on, and sends `Cache-Control: no-cache` for the page files so a browser never shows an old stylesheet after an update.

### 2.14 The offline report (`export.py`)

`python -m blindspot export` reads every result file, computes a sample pass (SARAMAGO over the Utah station with a 3° dish, from cached data only), and writes `docs/index.html`: the page with the stylesheet and script inlined and all data embedded as `window.BLINDSPOT_SNAPSHOT`. It needs no server and no network, so it can be opened from disk, emailed, or published on GitHub Pages. In this mode buttons that need the server are hidden, the dish page shows the pre-computed pass, and a banner says when it was exported.

### 2.15 Command line (`cli.py`)

| Command | What it does |
|---|---|
| `fetch [--force]` | download (or reuse) SATCAT and GP data |
| `census [--no-fetch]` | count six-digit objects; also rebuilds the globe data |
| `fixtures [--target N --control N]` | build the audit's test objects |
| `audit [--library X …] [--versions a,b] [--target N] [--rebuild-fixtures] [--no-save]` | test library versions |
| `scorecard` | releases, GitHub, downloads |
| `pinscan` | GitHub pin scan (needs `GITHUB_TOKEN`) |
| `pass --lat --lon [--catnr --alt --beam --min-el --hours --start --json]` | pointing check in the terminal |
| `record-manual --tool --version --alpha5 [--omm --stale-warning --evidence/--evidence-file --notes]` | record a hand test |
| `serve [--host --port]` | run the dashboard (default http://127.0.0.1:8000) |
| `export [--output]` | write the offline report |

### 2.16 Tests and CI

89 pytest tests cover the Alpha-5 codec and TLE formatting, the census rules and reconciliation, the globe data, HTTP caching and error messages, audit classification, the pass check, manual evidence handling, the pin-scan version logic, the JavaScript probe, the server endpoints and the export. GitHub Actions runs them, plus a syntax check of `web/app.js`, on every push.

### 2.17 The dependency checker (in the browser, `web/app.js`)

Runs entirely in the page; nothing is uploaded.

* **Empty input** → a prompt to paste a file.
* **Starts with `{`** → parsed as `package.json`. If the JSON is invalid you get "This looks like a package.json, but it isn't valid JSON (…)" with the parser's message. Dependencies are read from `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies`.
* **Contains a `[section]` line** → parsed as `pyproject.toml`:
  * PEP 621: `[project] dependencies = [ … ]` (single- or multi-line), `[project.optional-dependencies]` and `[dependency-groups]`;
  * Poetry: `[tool.poetry.dependencies]`, `[tool.poetry.dev-dependencies]` and `[tool.poetry.group.<name>.dependencies]`, where `name = "^2.12"` or `name = { version = "…" }`. Poetry's `^` and `~` become ranges (`^2.12` → `>=2.12,<3.0.0`) and a bare version means exact. The `python` entry is ignored.
* **Otherwise** → `requirements.txt`: each line must be a valid requirement (`name`, optional `[extras]`, optional version clauses, optional `; marker`) or `name @ url`. Options (`-r`, `--index-url`), URLs and prose are skipped, so plain text gives "0 dependencies found".
* **Assessment:**
  * `sgp4`: exact versions are matched against audit results (2.12 → "Blind: reported satellite 0 for #100000"); ranges are checked against 2.14.
  * `skyfield`: a note that the sgp4 version is what matters.
  * `satellite.js`: if every allowed version is below 6.0.0, Blind (no OMM); otherwise "Check" (raw "A0000" IDs from TLEs).
  * Anything else: "None of them are libraries we audited", with a pointer to gpconf for other parsers.

---

## 3. Every page, visual and interactive component

### 3.1 Visual system

* **Palette:**
  * deep indigo background `#07061a` with violet and magenta nebula glows and a faint diagonal milky-way band;
  * text `#f4f1ff`;
  * **pink** `#ff5fb8` = six-digit satellites, silent failures and misses;
  * **teal** `#5fe3cf` = works, fixed, the real path;
  * **lavender** `#bba8ff` = partly fixed, fix waiting;
  * **orange** `#ffb86b` = shows an error.

  Each colour has exactly one meaning everywhere.
* **Type:** a classic serif (Cormorant Garamond / EB Garamond / Palatino / Georgia, whichever the device has) for headlines and big numbers, the system sans-serif for text, a monospace for numbers, TLEs and code.
* **Surfaces:** translucent dark cards with a thin light border and 4 px corners; white "light" buttons for main actions; underlined text buttons for secondary ones.
* **Background:** one fixed layer behind every page, so there is never a seam; a starfield canvas (stars concentrated along the band, a few four-point sparkles) redrawn only when the window size changes.
* **Motion:** respects the system's "reduce motion" setting. The globe starts paused, animations are skipped and the final state is shown.

### 3.2 Galaxy Gate (entry screen)

* **What you see:** a full-screen deep-space view with a slowly turning spiral galaxy (two arms with pink and lavender haze, a bright core, about 14,000 stars, tilted so it reads as a disc), twinkling background stars, the eyebrow "An audit of the satellite catalog's six-digit overflow", the italic **blindspot** logo, the line "What satellite tracking software stopped seeing when the catalog passed 99,999." and a glowing pill-shaped **Enter** button with two rings pulsing outward.
* **How it's drawn:** the galaxy is rendered once into an off-screen image; each frame only rotates and tilts that image (one draw call), so it runs at 60 fps on modest hardware. The loop stops as soon as you enter.
* **Behaviour:** Enter (click, tap or keyboard) fades and slightly zooms the gate away and opens the intro popup. The page behind is loading meanwhile (the globe data downloads while you're on the gate). It is shown once per browser session (`sessionStorage`); a reload skips it, and a new tab or private window shows it again. Adding `?skipintro` to the URL skips both the gate and the popup (used for screenshots). Scrolling is locked while it's open.

### 3.3 Intro popup

* A native modal dialog (focus is kept inside it, Escape closes it, a click on the dimmed backdrop closes it). Reopen it at any time with **About** in the navbar.
* **Contents:**
  * the headline "The satellite catalog outgrew its box.";
  * three slot diagrams: `25544` fits five slots; `1|00000` has one digit too many; `A0000` is the Alpha-5 squeeze;
  * three short columns:
    * **The problem** (five characters, 100000 arrived 11 July 2026);
    * **The silent failure** (Alpha-5, tools drop the satellite or misread it, sgp4 2.12/2.13 report #0 with no error, CelesTrak publishes no TLEs for them);
    * **What Blindspot does** (counts, 11 library versions, dependency check, GitHub pin scan, antenna miss);
  * a live line filled from the data: "Right now 1,192 of the 16,963 active satellites (7.0%) and 1,357 objects in orbit have six-digit numbers, and about 75 more are catalogued every week."
* **Buttons:** Explore the globe (close and go home), How it works, See the evidence.

### 3.4 Navigation and pages

* A fixed navbar: logo (home), How it works, The evidence, Your project, Your dish, Limits, GitHub, About. It gains a dark blurred background once you scroll. On phones it sits on two rows and the link row scrolls sideways, keeping the current page's link in view.
* **Each navbar item is its own page.** The page shown is chosen by the address's `#` part (`#how`, `#evidence`, `#check`, `#dish`, `#limits`; no hash or `#top` = home), so every page has its own link, the browser's back and forward buttons work, and a link to something inside a page (for example `#matrix`) opens that page and scrolls to it (opening it if it's a collapsible section). Switching pages fades the new page in, scrolls to the top, updates the tab title ("The evidence · Blindspot"), underlines the current link and moves keyboard focus to the page heading for screen readers. The globe animation runs only while the home page is showing.

### 3.5 Home: the full-Earth globe

**Layout.**

* Desktop: headline on the left, the **whole planet** on the right, sized to fit the space the text leaves (its radius is the free box's smaller side ÷ 2 ÷ 1.16, leaving room for the ring of low-orbit satellites). The text's box is measured whenever the window or fonts change, so the planet never overlaps it and is never cropped.
* Tablets and phones (narrower than 900 px): the whole planet on top, the headline underneath.

**Copy.**

* Eyebrow "155 days after the headline" (days counted live from 11 July 2026).
* Headline "**1,192** satellites can't be seen by older tracking software." The number counts up and comes from the census, so it matches the globe.
* Line: "Number 100,000 was catalogued in July. Tools that never updated can't see it, or any satellite that came after it."
* Search box "Type a satellite number or name" with **Find it**, and **or pick one at random** (a random six-digit satellite).

**The globe itself.**

* **Every satellite in CelesTrak's active list** (16,963), not a sample, so the colour ratio is true: 15,771 white dots (five-digit) and 1,192 pink dots (six-digit), **7.0%** of active satellites. The legend states the counts and the 7.0%. The evidence page explains the separate "about 1 in 25" figure (1,357 of 34,426 objects in orbit including debris, 3.94%).
* **Physics:**
  * each object's position is computed in the browser from its OMM mean elements with two-body Kepler motion: mean motion n gives the semi-major axis a = ∛(μ/n²);
  * the mean anomaly advances from the data's epoch;
  * Kepler's equation is solved by Newton iteration;
  * the position in the orbit plane is rotated into space using the inclination, node and argument of perigee.

  This is good for showing the population but drifts over days (the page says so); the pointing check uses full SGP4.
* **Time:** runs at 30× real time; Pause/Play button.
* **Earth:**
  * a blue ocean gradient, soft teal land shapes and white cloud wisps placed on a fixed latitude/longitude pattern that turns with Earth's real rotation angle (Greenwich sidereal time);
  * a darkened limb and a lavender atmosphere glow.
* **Dots:** satellites behind the planet are hidden; those behind but outside the disc are drawn dimmer. White dots are drawn in one batch; pink dots get a small glow and are drawn on top.
* **Labels and rings:** labels on 100000 and the ISS. A dotted orbit line for SARAMAGO. The selected satellite gets pink pulsing rings and its full orbit drawn (solid in front, dashed behind).
* **Interaction:**
  * drag to turn; arrow keys turn too;
  * Ctrl/⌘ + scroll or pinch to zoom; + and − keys zoom;
  * plain scrolling scrolls the page;
  * hover shows a name tooltip; click or tap selects;
  * Escape deselects.
* **Legend** (bottom left): "Older tools can see these 15,771", "Older tools can't see these 1,192", the link **See the sky as older software does**, and the 7.0% note.
* **Legacy view:**
  * the pink dots fade out;
  * a banner says "**1,192 satellites just disappeared.** This is the sky in older software: they're missing from TLE files, or all labelled #0 by sgp4 ≤ 2.13. No error, no warning.";
  * the link becomes "Show every satellite again".
* **Hint** (bottom right): "Drag to turn the planet · click any dot" and Pause/Play.

**Selected-satellite panel.**

* The planet glides to the left (on phones it stays on top and the panel replaces the headline).
* Contents, top to bottom:
  1. Eyebrow "Selected satellite" and a close button.
  2. Name in title case.
  3. A description. SARAMAGO gets "A Portuguese satellite built by LusoSpace, launched 30 Mar 2026. On 11 July 2026 it became object number 100,000, the first one too big for the old format."; others get type, owner country and launch date.
  4. Two columns: **New format (OMM)** `100000` "Any size of number fits." and **Old format (TLE)** `A0000` with the letter in pink, "A letter replaces the first two digits. Only some tools know the trick."
  5. A pink dot line "Tools that only read the old format can't see this satellite." (five-digit satellites get "Older tools can see this one.").
  6. **Pick another one →**, **Check its next pass →** (live mode).
  7. A second search box so you can search again without closing the panel.
  8. A collapsible **Position, orbit and how each library reads it**, containing:
     * the number in slot boxes with the Alpha-5 arithmetic ("A = 10, so 10 × 10,000 + 0000 = 100000");
     * catalog facts (COSPAR ID, owner with a tooltip such as "CIS: Russia / former Soviet Union", type, launch);
     * live altitude, position and speed, updated twice a second;
     * orbit type, perigee–apogee, inclination, period and data epoch;
     * how each tested library version reads it ("TLE: reports #0, no error" in pink, "ID stays as text 'A0000'" in lavender, "reads #100000" in teal);
     * the same orbit as a colour-coded TLE (Alpha-5, rebuilt from OMM with valid checksums) and as OMM JSON.

**Home cards** below the globe: five cards (How it works, The evidence, Your project, Your dish, Limits), each with one sentence and "Open →".

### 3.6 How it works

* **Three beats** (cards aligned at the top so none carries empty space):
  1. *Every tracked object gets a catalog number*: "ISS (ZARYA) → #25544".
  2. *The old format has exactly five slots for it*: the start of a TLE line `1 25544U 98067A 26346.51` with the five-character field highlighted.
  3. *On 11 July 2026, #100000 arrived. It doesn't fit*: an animation that ticks 69997, 69998, 69999 in five slot boxes, shows "70000–99999: reserved", then 100000 with the extra "1" tipping out in pink. It ends with "Alpha-5 squeeze: A0000" and "python-sgp4 2.12 reads it as 0". It plays when it scrolls into view; Replay button.
* **Who's affected** card with "See the evidence →".
* **Type any catalog number:** type a number (or tap 25544, 69999, 100000, 339999, 400000) and see how it fits the TLE field, its Alpha-5 form with the letter's value, whether CelesTrak publishes it as TLE, and what python-sgp4 2.12–2.13, 2.14+/Skyfield and satellite.js report for it. Numbers in the reserved range and beyond 339999 get their own explanations.

### 3.7 The evidence

* **Heading** "Five months later, the problem is still there." (the month word is computed from the date), with a data-age chip ("CelesTrak data: 12 h old · source"; amber after 24 h, red if the latest download failed).
* **Stats row** with vertical dividers: pink **1,357** objects in orbit already have six-digit numbers; **+75** new six-digit numbers every week; **155** days since number 100,000 made the news; **101,650** highest catalog number. Below: "About 1 in 25 of the 34,426 tracked objects in orbit (3.94%)", what the globe shows, and the 1,192 → 1,187 reconciliation (section 2.5).
* **Which free tools can read it?** One row per tool at its newest tested version:
  * Columns: Can it read the number? / Does it use the new format? / Does it warn if data is old? / Fixed yet?
  * Sub-lines: "since 2.14 (Dec 2020)", "2.12 and 2.13: silently wrong", "Only as text 'A0000'".
  * Gpredict shows "Not tested yet · desktop app: needs a hand test" until you record one; then the recorded result. Now: "No: skipped without an error", tested by hand, 2.7.
  * Legend dots: Works, Partly, Shows an error, Silently wrong, Not tested.
  * On phones the table scrolls sideways, with a "Swipe sideways" hint and an edge fade while there's more to see.
  * Summary sentence in colour: "155 days later: 2 of 4 tools fixed, 1 partly fixed and 1 with a fix waiting." (categories with zero are left out).
* **"No error. Wrong satellite."** SARAMAGO's real Alpha-5 TLE (number field highlighted with padding so it never touches the next character), then side by side: python-sgp4 2.12 and 2.13 → `satellite 0` (pink), python-sgp4 2.14 → `satellite 100000` (teal), "Released 2.14 (Dec 2020); older versions are still installable." Then "0 of 11 tested versions warn about 30-day-old orbit data".
* **All 11 tested versions, side by side** (collapsible matrix): version (Skyfield shows its paired sgp4), verdict, Alpha-5 result ("reported #0" only where the ID was wrong), OMM result, plain-English summary, plus the test object, data epoch, control object, Python/Node versions and date.
* **Hand-tested tools** (collapsible): recorded hand tests with evidence links. In live mode, a form to record one (tool, version, Alpha-5, OMM, stale warning, evidence URL, notes) and Remove buttons.
* **What has already gone wrong:** four verified, dated, linked items:
  * our audit (sgp4 2.12/2.13 report SARAMAGO as #0);
  * SatNOGS DB release notes, 18 Nov (placeholder numbers, then switched to OMM);
  * Gpredict PR #446, 14 Nov (fix merged two weeks after its latest release);
  * Jonathan's Space Report No. 858, 1 Aug ("TLE format expired (sort of)").
* **What's still unsolved** (cards on a balanced grid, so no gaps):
  * 2 versions with silent wrong answers still installable (with the pin-scan count once measured);
  * 4 of 4 satellite.js versions return "A0000";
  * 0 of 11 warn about stale data (links to the dish page);
  * Gpredict's unreleased fix plus its hand-test status;
  * CelesTrak's TLE files leave all six-digit objects out.
* **Why it matters:** 18% of 178 CubeSats dead on arrival (The Space Review, with the caveat that most failures weren't software); 313 SatNOGS stations online; the pin-scan card:
  * **Not run:** "Not measured yet", explaining what the scan counts and that those versions fail silently, with "Needs a GitHub token…" (live) or "Not included in this snapshot".
  * **Run:** the total number of public projects pinned to broken versions.
  * **Total below 10:** a fallback paragraph: few turned up where search can see, but those versions fail silently and private code isn't searchable.
* **Projects still pinned to old versions** (only once the pin scan has run): one card per library with the count, files scanned out of files reported, the consequence and up to six example repositories with their pins.
* **Library by library:** one card per library:
  * status ("Latest release fixed before the headline", "Partly fixed", "Fix merged, not released");
  * notes; latest release and date, with whether the newest tested version works;
  * the Gpredict hand-test line;
  * reads since (version and date), silent-failure versions, raw-ID versions, paired versions, the fix PR and first release containing it;
  * versions tested, weekly downloads, GitHub stars;
  * related issues and PRs (merged/open/closed), with OMM-only matches marked "possibly related".
* **After the headlines:** a timeline from 11 July (SARAMAGO catalogued), AMSAT bulletin, JSR 858, gpconf's announcement (22 Sep), satellite.js PR #187 (28 Sep), Gpredict PR #446 (14 Nov), SatNOGS DB switching to OMM (18 Nov), to "Today · day 155".
* **Who else is working on this:** the tiebreak sentence (section 4.1), then eight rows, each with what it covers and what it leaves open: gpconf, Gpredict PR #446, satellite.js PR #187, python-sgp4 #170/#180, SatNOGS DB, alpha5 (npm), CelesTrak, commercial trackers (not examined). Then the searches we ran.
* **The newest six-digit objects:** a table (catalog number, name, COSPAR ID, type, launch, owner code with tooltip) and a bar chart of what has six-digit numbers (payloads, debris, rocket bodies, unknown). Clicking a row opens the **details drawer** (side panel on desktop, bottom sheet on phones) with the same details as the globe panel, plus "Show on the globe" and "Check its next pass".
* **Re-run the evidence** (live, not read-only): re-download the catalog (cached 2 h), re-check releases and GitHub (~30 s), scan GitHub for old pins (~2 min, explains if no token), and re-test every library version against any six-digit target (~3 min), each with a live log, progress bar and time estimate. Results refresh the whole page when done.

### 3.8 Your project

The dependency checker (section 2.17):

* a text area with **Check** and three example buttons (requirements.txt, pyproject.toml, package.json);
* results as a list with a coloured verdict pill per audited library (Blind / Check / OK / Note) and a one-line explanation.

### 3.9 Your dish: the antenna miss simulator

* **Form:**
  * four real SatNOGS station presets (Utah, Netherlands, Japan, Argentina; locations rounded to 0.1°, about 10 km), each with a link to its SatNOGS page;
  * catalog number (default 100000);
  * latitude, longitude, altitude;
  * **beamwidth, default 3°**, with antenna presets: X-band dish 1°, 3 m S-band dish 3°, UHF Yagi 20°, VHF Yagi 30°;
  * minimum elevation 10°; search window 24 h.

  Choosing a preset re-runs the check. Invalid fields are named in an error message.
* The check runs automatically the first time the page is opened (live mode).
* **Verdict card:** "With 30-day-old orbit data and a 3° beam · **Likely miss**: the worst-case error is wider than the beam." in pink (teal for On target, lavender for Marginal). Under it, the satellite, and "pass times from live orbit data, 1.7 days old" with a neutral "live data" tag, making clear that the pass itself uses current data while the verdict simulates old data.
* **Data-age slider:** 0–30 days, **starting at 30** (a station that stopped updating), with "use today's data age" to jump to the real age.
  * Every move recomputes:
    * position error = 1 + 3 × age km;
    * angle = atan2(error, range at the highest point);
    * time offset = error ÷ orbital speed;
    * the verdict.
  * At 30 days for SARAMAGO over Utah: 91 km, 10.28°, 11.9 s.
* **Sky plot** (a polar chart of the sky above the station: centre = straight up, edge = horizon, N/E/S/W around it, rings at 0°, 30°, 60°):
  * the real path in teal;
  * the path old data predicts as a dashed pink line (the same track shifted in time by the offset);
  * the real satellite at the highest point (teal dot);
  * where the antenna points (pink ring), joined by a dotted line;
  * a small square marking the close-up area.

  **Play the pass** animates both along their paths. Every shape has a hover explanation.
* **Close-up**, to scale in degrees:
  * centred on where the antenna points;
  * the beam (teal circle, radius = beamwidth ÷ 2) and the worst-case error circle (dashed pink);
  * the real satellite placed at the error distance in its true direction of travel (from the local azimuth/elevation difference, scaled by cos elevation);
  * a scale bar (0.1°, 0.5°, 1° or 5°).

  The close-up's width adapts (the larger of 0.75 × beam, 1.3 × error), so a 1–3° error is clearly visible even when the two paths overlap on the big plot. The text explains it: "In the worst case the real satellite is 10.28° away, outside the 3° beam (±1.5°)."
* **Details:** rise, highest point and set times (UTC), date, highest elevation and azimuth, range, beamwidth, position error, pointing error, early/late seconds, the model's source and how many passes are in the window.
* **Errors:** no pass in the window, always above the horizon, "No orbit data for #999999: that number isn't in the satellite catalog yet.", "Couldn't reach CelesTrak…".
* **In the offline report** the form is disabled and the pre-computed pass is shown with a note.

### 3.10 Limits

* **Limits:**
  * not a collision-avoidance tool;
  * many CubeSat losses are hardware;
  * three open-source libraries plus hand tests, commercial software not tested;
  * "fixed since" means earliest tested version;
  * the pointing model is from the literature, low orbit only;
  * the globe uses simplified physics;
  * the pin scan is a lower bound;
  * counts come from CelesTrak's public catalog.
* **Next steps:** satellite.js returning numeric IDs by default, an optional stale-data warning in python-sgp4, a monthly public tracker, hand-testing desktop apps.
* **How it was built:** AI disclosure (we wrote the base code and did all research, content and testing; AI assistance helped extend and audit the build) and the repository link.
* **Data on this page:** every source with its timestamp and age (CelesTrak SATCAT, GP active, audit, scorecard, pin scan "not run yet (needs GITHUB_TOKEN)" or its result, hand tests, snapshot export time).
* **Glossary:** catalog number, TLE, Alpha-5, OMM, SGP4, epoch, beamwidth, COSPAR ID. The same definitions pop up when you hover, focus or tap any dotted-underlined term anywhere.

### 3.11 Footer and modes

* **Footer:** "Not a collision-avoidance tool. Data: CelesTrak (Dr T.S. Kelso), PyPI, npm and GitHub.", plus:
  * live: "Data as of 12 Dec 2026.";
  * snapshot: "Offline snapshot exported …".
* **Modes:**
  * **live** (everything works);
  * **read-only server** (a banner; no downloads, re-tests or edits);
  * **offline snapshot** (a banner; data frozen at export time).

### 3.12 Accessibility and performance

* **Accessibility:**
  * skip link;
  * every control is reachable by keyboard; the globe is focusable with arrow, +/−, Escape keys;
  * visible focus rings;
  * ARIA labels on the canvas, dialog, live regions for results;
  * text colours meet WCAG AA contrast on the background;
  * reduced motion respected.
* **Performance** (measured in headless Chrome at 1440 × 900, 2× pixel density):
  * entry screen 60 fps, globe 60 fps, globe with a satellite selected 60 fps;
  * the globe stops drawing when another page is shown, the gate stops when you enter, and the starfield is drawn only on resize;
  * table scroll hints share one listener;
  * the globe data is one 2.3 MB request, loaded while the gate is showing.

---

## 4. Competitors and evidence

### 4.1 Blindspot vs gpconf

gpconf (generalperturbations.com, announced on the Libre Space forum on 22 September 2026) is an independent, well-made **conformance corpus**: 21 test cases (Alpha-5, six- and nine-digit IDs, OMM in four formats) run against parsers, a live tracker, and findings reported to eight libraries; its site listed 38 findings, 24 fixed, on 12 December 2026.

The tiebreak, as it appears on the evidence page: **gpconf tests parsers at one version; Blindspot measures the impact: objects affected, versions over time, projects still pinned, antennas that miss.**

In detail:

| | gpconf | Blindspot |
|---|---|---|
| Question | Is this parser correct? | Who is affected, and how badly? |
| Versions | One pinned version per parser, tested in depth | Each library **across released versions** (11 versions), showing exactly when it was fixed and which old versions still fail silently |
| Population | Not counted | Daily census: 1,357 objects in orbit, 1,192 active satellites, +75 a week, with history |
| Real-world use | Not measured | GitHub pin scan of projects still pinned to broken versions; dependency checker for your own project |
| Consequence | Not modelled | Pass prediction and pointing error vs beamwidth: whether a real ground station's antenna misses |
| Audience | Parser maintainers | The people downstream: ground stations, CubeSat teams, app developers |

If you maintain a parser, gpconf is the better tool, and the page says so. Blindspot is complementary and cites it.

### 4.2 What the Gpredict 2.7 hand test proves

Gpredict's Alpha-5 fix exists only in its source code (merged 14 Nov 2026); the 2.7 release (1 Nov 2026) is what radio amateurs actually install. The hand test answers: **does the software people actually run today see SARAMAGO?**

* If 2.7 shows SARAMAGO with number 100000, the fix landed some other way and the scorecard should say so (record `pass`; the status becomes "fixed").
* If it shows another number (for example 0 or a truncated value) with no error, that's the same silent failure as sgp4 2.12/2.13, now in a desktop app (record `wrong_id`).
* If it refuses to import the TLE or the satellite never appears, the satellite is invisible to every 2.7 user (record `unsupported`); if it shows an error, `crash`.

Recorded with a screenshot, it turns the "Fix merged, not released" row from an inference into evidence: the tools table, the unsolved card, the scorecard card, the timeline and the hand-tested list all update automatically and link to the screenshot. Until you record it, the page says plainly "Not hand-tested yet". It never guesses.

### 4.3 What the GitHub pin scan proves

The audit shows that old versions misbehave; the pin scan shows **those versions are still in use**. It counts public repositories whose `requirements.txt` pins `sgp4==` below 2.14, or whose `package.json` only allows satellite.js below 6.0.0. Each one installs a version that, in our audit, reports six-digit satellites wrongly (sgp4) or can't read OMM (satellite.js).

What it does not prove: it's a lower bound (search is approximate and capped at 1,000 files per query; private code, lock files and other file names are invisible), and a pinned project may not use satellites from 2026. If the count is small, the page leans on the silent-failure finding rather than overstating the number.

---

## 5. Manual setup you must do yourself

Everything below is in order. Commands assume macOS or Linux in a terminal opened in the project folder (`cd ~/Desktop/blindspot`); Windows notes are given where they differ.

### 5.1 Check the tools you need

1. Python 3.12: `python3 --version` should print 3.12.x (3.11+ works; CI uses 3.12).
2. Node.js 18 or newer (only for re-running the satellite.js audit and the CI script check): `node --version`.
3. Git: `git --version`.
4. A web browser (Chrome, Safari, Firefox or Edge).

### 5.2 Create the environment (once)

```bash
python3 -m venv .venv
```

```bash
source .venv/bin/activate
```

(Windows PowerShell: `.venv\Scripts\Activate.ps1`.) Your prompt now starts with `(.venv)`. Do this activation in every new terminal.

```bash
pip install -r requirements-dev.txt
```

Check it worked:

```bash
python -m pytest -q
```

You should see `89 passed`.

### 5.3 Create a GitHub token (for the pin scan)

1. Go to github.com → your avatar → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Name it "blindspot pin scan", expiry 7 days, repository access **Public repositories (read-only)**. No extra permissions are needed.
3. Click **Generate token** and copy it (it starts with `github_pat_`). You won't see it again.
4. In the terminal (this lasts until you close it; never commit it, never paste it into a file that's tracked):

```bash
export GITHUB_TOKEN=paste_your_token_here
```

(PowerShell: `$env:GITHUB_TOKEN="paste_your_token_here"`.) Check: `python -c "import os; print(bool(os.environ.get('GITHUB_TOKEN')))"` prints `True`.

### 5.4 Refresh the data (the day you record or present)

Run these in order. Each prints a summary; look for the checks listed.

```bash
python -m blindspot census
```

Downloads the catalog (at most once every 2 hours). Check: it prints the six-digit counts and "every active one" for the globe; no "download failed".

```bash
python -m blindspot scorecard
```

About 30 s. Check: four libraries listed with statuses; with the token set there should be no "rate limit" warnings.

```bash
python -m blindspot audit
```

About 3 minutes the first time (installs 11 versions into `data/envs/`; needs internet and Node.js). Check: 11 lines, sgp4 2.12/2.13 "blind" with satellite 0, 2.14+ "sees", satellite.js "partial". If Node isn't installed, only the satellite.js lines fail; install Node and re-run.

```bash
python -m blindspot pinscan
```

About 2 minutes (needs `GITHUB_TOKEN`). Check: two targets with "files scanned" and "repositories pinned below". Write the totals down; they will appear on the evidence page, the Why-it-matters card and the data-sources list.

### 5.5 Run the dashboard and check it

```bash
python -m blindspot serve
```

Open http://127.0.0.1:8000 and check:

1. The galaxy entry screen appears; **Enter** opens the intro popup; its bottom line shows the live counts.
2. **Explore the globe:** the whole Earth is visible beside the headline; pink dots are a small minority (7%).
3. Type `100000`, press Enter: the Saramago panel shows `100000` and `A0000`.
4. **The evidence:**
   * the tools table and summary sentence;
   * the pin-scan card now shows a number instead of "Not measured yet";
   * a "Projects still pinned to old versions" section appears.
5. **Your dish:** the verdict says Likely miss at 30 days with a 3° beam.
6. **Your project:** press "pyproject.toml example": sgp4 2.12 is marked Blind.

To see the entry screen again, open the address in a new tab or private window (it shows once per browser session). Stop the server with Ctrl+C.

### 5.6 Hand-test Gpredict 2.7 with SARAMAGO's TLE

1. **Install Gpredict 2.7.**
   * macOS: `brew install gpredict` if your Homebrew provides 2.7.
   * Linux: your package manager.
   * Windows/other: the release on github.com/csete/gpredict/releases.

   Open **Help → About** and confirm it says 2.7. If you can only get another version, test that and record its real version number.
2. **Write the TLE file** (SARAMAGO's real Alpha-5 TLE from the audit fixtures) into your home folder:

   ```bash
   python -c "import json; f=json.load(open('data/fixtures.json'))['target']; open('saramago.txt','w').write('SARAMAGO\n'+'\n'.join(f['tle'])+'\n')"
   ```

   ```bash
   mkdir -p ~/saramago-tle && mv saramago.txt ~/saramago-tle/ && cat ~/saramago-tle/saramago.txt
   ```

   You should see three lines: `SARAMAGO`, a line starting `1 A0000U`, a line starting `2 A0000`.
3. **Import it.**
   * In Gpredict's preferences, under TLE update, enable adding new satellites to the local database if your version offers that option.
   * Then use **Edit → Update TLE data → From local files…** and choose the `~/saramago-tle` folder.
   * Read the summary it shows (how many satellites updated/added/skipped) and take a screenshot of it.
4. **Look for the satellite.** Open a module's properties (or create a new module) and search the satellite list for `SARAMAGO` and for `100000`.
   * If it's there, add it, open its details (right-click → satellite info) and note the **catalog number** Gpredict shows.
   * Compare its position roughly with the Blindspot globe panel's "Right now" values.
5. **Take a screenshot** that shows the result (the satellite with its number, or the import summary / empty search if it's missing). Save it as `~/Desktop/gpredict-2.7.png`.
6. **Choose the outcome:**
   * `pass`: listed as 100000, position plausible;
   * `wrong_id`: listed but under another number, no error;
   * `bad_orbit`: number right, position clearly wrong;
   * `unsupported`: not imported / not found, no error;
   * `crash`: error message or Gpredict closed.
7. **Record it** (replace `wrong_id` with your outcome; `--stale-warning no` unless Gpredict warned about old data):

   ```bash
   python -m blindspot record-manual --tool Gpredict --version 2.7 --alpha5 wrong_id --omm unsupported --stale-warning no --evidence-file ~/Desktop/gpredict-2.7.png --notes "Imported SARAMAGO's Alpha-5 TLE via Update TLE from local files"
   ```

   Check: it prints the stored entry and the screenshot is now at `docs/evidence/gpredict-2.7.png`.
8. Reload the dashboard: the Gpredict row, the unsolved card, its scorecard card and the timeline now show your result with "See the evidence →".
9. Refresh the scorecard so the status reflects the hand test:

   ```bash
   python -m blindspot scorecard
   ```

### 5.7 Export the offline report

```bash
python -m blindspot export
```

Check:

* it prints `Offline report written to …/docs/index.html`;
* open it with `open docs/index.html` (Windows: `start docs\index.html`);
* you see the entry screen, and pages work without the server;
* the dish page shows the pre-computed pass;
* the evidence page shows your pin-scan numbers and Gpredict result.

### 5.8 Optional: the terminal demo

```bash
./demo.sh
```

(Windows: `.\demo.ps1`.) It walks through the census, the before/after audit, all versions and the pointing check using cached data, pausing between steps. Useful as a backup if the network fails during a presentation.

### 5.9 Commit and push to GitHub

Your work is on the branch `feature/sky-map-redesign`; commits so far are local only.

```bash
git status
```

Make sure nothing secret is listed (no `.env`; the token was only in your shell).

```bash
git add -A
```

```bash
git commit -m "Refresh data, pin scan and Gpredict 2.7 hand test"
```

```bash
git push -u origin feature/sky-map-redesign
```

Then on github.com/lostlotus333/blindspot:

1. Click **Compare & pull request**, check the diff, and merge it into `main`.
2. Open the **Actions** tab and confirm the "tests" workflow is green.

### 5.10 Optional: publish the offline report on GitHub Pages

1. On GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main`, folder `/docs` → Save**.
2. After a minute or two, the page is at `https://lostlotus333.github.io/blindspot/`. Open it and check the entry screen, the globe and the evidence page. The screenshot evidence loads from `docs/evidence/`.
3. Remember it's public: anyone with the link can see it.

### 5.11 Before you present: final checklist

* [ ] `python -m pytest -q` → 89 passed
* [ ] Data refreshed today (5.4); the evidence page's data chip says hours, not days
* [ ] Pin-scan number visible on the evidence page and in "Data on this page"
* [ ] Gpredict 2.7 result recorded with its screenshot
* [ ] `docs/index.html` exported after the last data change
* [ ] Pushed, CI green, Pages (if used) showing the new version
* [ ] Open the site in a private window so the galaxy entry screen and intro appear for the audience
* [ ] Optional external steps that are yours to do: the forum post to the SatNOGS/Libre Space community and any upstream issue (for example proposing a stale-data warning in python-sgp4). Blindspot doesn't post anything for you.
