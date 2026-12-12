// Standalone probe for one installed version of satellite.js.
// Usage: node probe_js.mjs <install_dir> <fixtures.json>
// Prints one JSON object with raw observations; classification happens in Python.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function dist(a, b) {
  return Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0));
}

function toNumberOrRaw(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return value;
}

function observe(lib, build, obj) {
  const out = { exception: null, satnum: null, error_code: null, position_error_km: null,
                stale_warned: false, stale_messages: [] };
  try {
    const satrec = build();
    out.satnum = toNumberOrRaw(satrec.satnum);
    const pv = lib.propagate(satrec, new Date(obj.check_time.iso));
    out.error_code = satrec.error ?? 0;
    const p = pv && pv.position;
    if (p && typeof p === "object" && [p.x, p.y, p.z].every(Number.isFinite)) {
      out.position_error_km = dist([p.x, p.y, p.z], obj.reference_position_km);
    }
    const originalWarn = console.warn;
    console.warn = (...args) => out.stale_messages.push(args.join(" "));
    try {
      lib.propagate(satrec, new Date(obj.stale_time.iso));
    } catch (err) {
      out.stale_messages.push(`exception: ${err.message}`);
    } finally {
      console.warn = originalWarn;
    }
    out.stale_warned = out.stale_messages.length > 0;
  } catch (err) {
    out.exception = `${err.name}: ${err.message}`;
  }
  return out;
}

async function main() {
  const [installDir, fixturesPath] = process.argv.slice(2);
  if (!installDir || !fixturesPath) {
    console.log(JSON.stringify({ fatal: "usage: probe_js.mjs <install_dir> <fixtures.json>" }));
    return;
  }
  try {
    const fixtures = JSON.parse(readFileSync(fixturesPath, "utf8"));
    const require = createRequire(join(installDir, "package.json"));
    const entry = require.resolve("satellite.js");
    const imported = await import(pathToFileURL(entry).href);
    const lib = imported.twoline2satrec ? imported : imported.default;
    const pkg = JSON.parse(readFileSync(join(installDir, "node_modules", "satellite.js", "package.json"), "utf8"));

    const fromTle = (obj) => () => lib.twoline2satrec(obj.tle[0], obj.tle[1]);
    const checks = {
      control: observe(lib, fromTle(fixtures.control), fixtures.control),
      alpha5: observe(lib, fromTle(fixtures.target), fixtures.target),
    };
    if (typeof lib.json2satrec === "function") {
      checks.omm = { ...observe(lib, () => lib.json2satrec(fixtures.target.omm), fixtures.target), supported: true };
    } else {
      checks.omm = { supported: false };
    }
    console.log(JSON.stringify({ versions: { library: pkg.version }, checks }));
  } catch (err) {
    console.log(JSON.stringify({ fatal: `${err.name}: ${err.message}`, traceback: String(err.stack).slice(-2000) }));
  }
}

main();
