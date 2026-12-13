# Scripted demo for Windows PowerShell. Runs from cached data and cached library installs, so it works offline.
# Prepare once beforehand (online):  python -m blindspot census; python -m blindspot audit; python -m blindspot scorecard
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot

$Py  = if ($env:PYTHON)   { $env:PYTHON }   else { "python" }
# Default: SatNOGS station 2550 (Utah State University), rounded to 0.1 degrees, as in the dashboard.
$Lat = if ($env:DEMO_LAT) { $env:DEMO_LAT } else { "41.7" }
$Lon = if ($env:DEMO_LON) { $env:DEMO_LON } else { "-111.8" }
$Alt = if ($env:DEMO_ALT) { $env:DEMO_ALT } else { "1382" }

function Pause-Demo { Write-Host ""; Read-Host "[press Enter]" | Out-Null; Clear-Host }
function Title($text) { Write-Host ""; Write-Host "== $text ==" -ForegroundColor Yellow; Write-Host "" }
function Run { & $Py -m blindspot @args; if ($LASTEXITCODE -ne 0) { throw "blindspot $($args[0]) failed" } }

Clear-Host
Title "1. How many objects can't TLE-only software see?"
Run census --no-fetch
Pause-Demo

Title "2. The same satellite, before and after the fix (python-sgp4 2.13 vs 2.27)"
Run audit --library sgp4 --versions 2.13,2.27 --no-save
Pause-Demo

Title "3. Every library and version we tested"
Run audit --no-save
Pause-Demo

Title "4. Pointing check for satellite #100000 with a 3-degree dish"
Run pass --catnr 100000 --lat $Lat --lon $Lon --alt $Alt --beam 3
Pause-Demo

Title "5. Offline report"
Run export
Write-Host "Open docs\index.html in a browser."
