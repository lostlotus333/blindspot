#!/usr/bin/env bash
# Scripted demo: runs entirely from cached data and cached library installs, so it works offline.
# Prepare once beforehand (online):  python -m blindspot census && python -m blindspot audit && python -m blindspot scorecard
set -euo pipefail
cd "$(dirname "$0")"

PY="${PYTHON:-python3}"
# Default: SatNOGS station 2550 (Utah State University), rounded to 0.1 degrees, as in the dashboard.
LAT="${DEMO_LAT:-41.7}"
LON="${DEMO_LON:--111.8}"
ALT="${DEMO_ALT:-1382}"

pause() { printf "\n\033[2m[press Enter]\033[0m"; read -r _; clear; }
title() { printf "\n\033[1;33m== %s ==\033[0m\n\n" "$1"; }

clear
title "1. How many objects can't TLE-only software see?"
$PY -m blindspot census --no-fetch
pause

title "2. The same satellite, before and after the fix (python-sgp4 2.13 vs 2.27)"
$PY -m blindspot audit --library sgp4 --versions 2.13,2.27 --no-save
pause

title "3. Every library and version we tested"
$PY -m blindspot audit --no-save
pause

title "4. Pointing check for satellite #100000 with a 3-degree dish"
$PY -m blindspot pass --catnr 100000 --lat "$LAT" --lon "$LON" --alt "$ALT" --beam 3
pause

title "5. Offline report"
$PY -m blindspot export
echo "Open docs/index.html in a browser."
