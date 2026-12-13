/* Blindspot dashboard. Works in two modes:
 *  - live: talks to the FastAPI server (`python -m blindspot serve`)
 *  - snapshot: data embedded by `python -m blindspot export` (works offline, read-only)
 */
// Runs once the DOM exists, whether loaded with `defer` (server) or inlined in <head> (offline export).
function blindspotMain() {
  "use strict";

  const SNAPSHOT = window.BLINDSPOT_SNAPSHOT || null;
  const LIVE = SNAPSHOT === null;
  const HEADLINE_DATE = "2026-07-11";
  const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const DEG = Math.PI / 180;
  let STATUS = null;          // /api/status in live mode
  let CAN_ACT = LIVE;         // false in snapshot mode and on a read-only server
  const loaded = new Set();
  const dataCache = new Map();

  // =====================================================================
  // Helpers
  // =====================================================================
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (value, digits = 0) => (value === null || value === undefined || value === "" || Number.isNaN(Number(value)))
    ? "—" : Number(value).toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const pill = (label, kind, title) => `<span class="pill pill--${kind}"${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</span>`;
  const dateOnly = (iso) => (iso ? String(iso).slice(0, 10) : "—");
  const utc = (iso) => (iso ? `${String(iso).replace("T", " ").slice(0, 16)} UTC` : "—");
  const niceDate = (iso) => {
    if (!iso) return "—";
    const d = new Date(String(iso).length === 10 ? `${iso}T00:00:00Z` : iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  };
  const list = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
  const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;

  function ageText(iso) {
    const ms = Date.now() - Date.parse(iso);
    if (!Number.isFinite(ms)) return "unknown age";
    const hours = ms / 3.6e6;
    if (hours < 1) return "under 1 h";
    if (hours < 48) return `${Math.round(hours)} h`;
    return `${Math.round(hours / 24)} days`;
  }
  function daysSinceHeadline() {
    const [y, m, d] = HEADLINE_DATE.split("-").map(Number);
    const now = new Date();
    return Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(y, m - 1, d)) / 86400000);
  }

  // A green / amber / red dot with "<label>: N h old"; amber over a day, red if the latest download failed.
  function dataChip(el, { label, iso, stale = false, href = "", hrefText = "" }) {
    if (!el) return;
    if (!iso) { el.hidden = true; return; }
    const hours = (Date.now() - Date.parse(iso)) / 3.6e6;
    el.className = `data-chip${stale ? " data-chip--stale" : hours > 24 ? " data-chip--old" : ""}`;
    el.title = `${label} ${utc(iso)}${stale ? ". The latest download failed, so this older copy is in use." : ""}`;
    el.innerHTML = `${esc(label)}: ${esc(ageText(iso))} old${stale ? " · download failed" : ""}${href ? ` · ${link(href, hrefText || "source")}` : ""}`;
    el.hidden = false;
  }

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
    } catch (_) {
      throw new ApiError("Can't reach the Blindspot server. Is `python -m blindspot serve` still running?", 0);
    }
    let body = null;
    try { body = await response.json(); } catch (_) { /* non-JSON error page */ }
    if (!response.ok) {
      const detail = body && body.detail;
      const message = Array.isArray(detail)
        ? detail.map((d) => `${Array.isArray(d.loc) ? `${d.loc[d.loc.length - 1]}: ` : ""}${d.msg}`).join("; ")
        : (detail || `HTTP ${response.status}`);
      throw new ApiError(message, response.status);
    }
    return body;
  }

  async function getData(name, { fresh = false } = {}) {
    if (!LIVE) {
      const value = SNAPSHOT[name];
      if (!value) throw new ApiError("Not included in this snapshot.", 404);
      return value;
    }
    if (!fresh && dataCache.has(name)) return dataCache.get(name);
    // Skip a request the server has already said would 404 (keeps the console clean).
    if (!fresh && STATUS && STATUS.results && STATUS.results[name] === false) throw new ApiError("Not created yet.", 404);
    const value = await api(`/api/${name}`);
    dataCache.set(name, value);
    return value;
  }
  // Resolves to the data, or null when it is missing; never rejects (used for optional context).
  const tryData = (name) => getData(name).catch(() => null);

  // =====================================================================
  // Loading, empty and error states
  // =====================================================================
  const SKELETONS = {
    counter: '<div class="sk-grid sk-grid--counter"><div class="sk" style="height:280px"></div><div class="sk" style="height:280px"></div></div>',
    table: '<div class="sk-grid"><div class="sk" style="height:150px"></div><div class="sk" style="height:360px"></div></div>',
    cards: '<div class="sk-grid sk-grid--cards"><div class="sk" style="height:300px"></div><div class="sk" style="height:300px"></div><div class="sk" style="height:300px"></div></div>',
    dish: '<div class="sk-grid sk-grid--dish"><div class="sk" style="height:420px"></div><div class="sk" style="height:420px"></div></div>',
    rows: '<div class="sk-grid"><div class="sk" style="height:70px"></div><div class="sk" style="height:70px"></div><div class="sk" style="height:70px"></div></div>',
  };
  const skeleton = (el, kind = "rows") => { el.innerHTML = SKELETONS[kind] || SKELETONS.rows; };
  function empty(el, title, message, devCommand) {
    el.innerHTML = `<div class="state"><h3>${esc(title)}</h3><p>${esc(message)}</p>
      ${devCommand && CAN_ACT ? `<p class="note">For developers: <code>${esc(devCommand)}</code></p>` : ""}</div>`;
  }
  function failure(el, message, retry) {
    el.innerHTML = `<div class="state state--error"><h3>Something went wrong</h3><p>${esc(message)}</p>
      ${retry ? '<button class="btn" type="button" data-retry>Try again</button>' : ""}</div>`;
    if (retry) $("[data-retry]", el).addEventListener("click", retry);
  }
  async function loadSection(name, el, kind, render, emptyInfo, { fresh = false } = {}) {
    skeleton(el, kind);
    try {
      await render(await getData(name, { fresh }));
    } catch (err) {
      if (err.status === 404) {
        if (LIVE) empty(el, emptyInfo.title, emptyInfo.message, emptyInfo.command);
        else empty(el, "Not included in this snapshot", "This report was exported before these results existed.");
      } else {
        failure(el, err.message, () => loadSection(name, el, kind, render, emptyInfo, { fresh: true }));
        if (!(err instanceof ApiError)) console.error(err);
      }
    }
  }

  // =====================================================================
  // Background jobs, with progress and a time estimate
  // =====================================================================
  const markHave = (...names) => { if (STATUS && STATUS.results) names.forEach((n) => { STATUS.results[n] = true; }); };

  async function runJob(url, jobEl, button, onDone, body) {
    button.disabled = true;
    jobEl.hidden = false;
    jobEl.className = "job";
    jobEl.innerHTML = '<div class="job__title"><span class="spinner"></span>Starting…</div>';
    try {
      let job = await api(url, { method: "POST", body: JSON.stringify(body || {}) });
      while (job.state === "running") {
        renderJob(jobEl, job);
        await new Promise((r) => setTimeout(r, 1000));
        job = await api(`/api/jobs/${job.id}`);
      }
      renderJob(jobEl, job);
      if (job.state === "done") await onDone();
    } catch (err) {
      jobEl.className = "job job--failed";
      jobEl.innerHTML = `<div class="job__title">Couldn't start</div>${esc(err.message)}`;
    } finally {
      button.disabled = false;
    }
  }

  function renderJob(el, job) {
    let progress = "";
    const p = job.progress;
    if (p && p.total) {
      const pct = (p.done / p.total) * 100;
      const elapsed = (Date.now() - Date.parse(job.started_at)) / 1000;
      const eta = p.done > 0 && p.done < p.total ? Math.round((elapsed / p.done) * (p.total - p.done)) : null;
      progress = `<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}"><span style="width:${pct}%"></span></div>
        <div>Step ${Math.min(p.done + 1, p.total)} of ${p.total}${p.label && p.label !== "done" ? `: ${esc(p.label)}` : ""}${eta !== null ? ` · about ${eta < 90 ? `${eta} s` : `${Math.round(eta / 60)} min`} left` : ""}</div>`;
    }
    const title = job.state === "running" ? '<span class="spinner"></span>Working…'
      : job.state === "done" ? "Done" : `Failed: ${esc(job.error || "")}`;
    el.className = `job${job.state === "failed" ? " job--failed" : ""}`;
    el.innerHTML = `<div class="job__title">${title}</div>${progress}${job.log.slice(-8).map((l) => `<div>${esc(l)}</div>`).join("")}`;
    el.scrollTop = el.scrollHeight;
  }

  // =====================================================================
  // Starfield: drawn once (and on resize); the slow twinkle is a CSS layer
  // =====================================================================
  function drawStarfield() {
    const canvas = $("#starfield");
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth, h = window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    let seed = 7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };   // stable between resizes
    const count = Math.round(clamp((w * h) / 4200, 90, 420));
    for (let i = 0; i < count; i += 1) {
      const r = rand() ** 3 * 1.3 + 0.25;
      const a = rand() * 0.55 + 0.15;
      const tint = rand() < 0.1 ? "255,226,176" : rand() < 0.2 ? "190,212,255" : "235,240,250";
      ctx.fillStyle = `rgba(${tint},${a})`;
      ctx.beginPath(); ctx.arc(rand() * w, rand() * h, r, 0, Math.PI * 2); ctx.fill();
    }
  }

  // =====================================================================
  // Glossary and hover/tap definitions
  // =====================================================================
  const GLOSSARY = {
    catalog: ["Catalog number", "The number the US Space Force gives each tracked object, in order. Also called the NORAD ID. The ISS is 25544."],
    tle: ["TLE", "Two-line element set: an object's orbit written as two 69-character lines of fixed-width text, a format from the 1960s. The catalog number gets characters 3–7, so five digits."],
    alpha5: ["Alpha-5", "A workaround that fits numbers up to 339999 into five characters by writing the first two digits as a letter: A = 10, B = 11 … Z = 33 (I and O are skipped). 100000 becomes A0000."],
    omm: ["OMM", "Orbit Mean-elements Message: the same orbit data as JSON, XML, CSV or KVN, with no five-digit limit. CelesTrak publishes six-digit objects only in these formats."],
    sgp4: ["SGP4", "The standard model that turns TLE or OMM data into a satellite position. python-sgp4 and satellite.js implement it; Skyfield uses python-sgp4."],
    epoch: ["Epoch", "The moment the orbit data describes. Predictions drift the further you get from it: roughly 1–3 km a day in low orbit."],
    beamwidth: ["Beamwidth", "How wide an antenna's beam is, in degrees. A narrow beam reaches farther but has to point more precisely."],
    cospar: ["COSPAR ID", "The international designator: launch year, launch number and piece letter, such as 1998-067A for the ISS."],
  };

  const Terms = (() => {
    const tip = $("#term-tip");
    let current = null;
    function show(el) {
      const entry = GLOSSARY[el.dataset.term];
      if (!entry) return;
      current = el;
      tip.innerHTML = `<b>${esc(entry[0])}</b>: ${esc(entry[1])}`;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const top = r.bottom + 8 + tip.offsetHeight > window.innerHeight ? r.top - tip.offsetHeight - 8 : r.bottom + 8;
      tip.style.left = `${clamp(r.left, 8, window.innerWidth - tip.offsetWidth - 8)}px`;
      tip.style.top = `${top}px`;
    }
    function hide() { tip.hidden = true; current = null; }
    function init() {
      document.addEventListener("mouseover", (e) => { const t = e.target.closest(".term"); if (t) show(t); });
      document.addEventListener("mouseout", (e) => { if (e.target.closest(".term")) hide(); });
      document.addEventListener("focusin", (e) => { const t = e.target.closest(".term"); if (t) show(t); });
      document.addEventListener("focusout", (e) => { if (e.target.closest(".term")) hide(); });
      document.addEventListener("click", (e) => {
        const t = e.target.closest(".term");
        if (t) { if (current === t) hide(); else show(t); } else if (current) hide();
      });
      window.addEventListener("scroll", hide, { passive: true });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
      $("#glossary").innerHTML = Object.entries(GLOSSARY)
        .map(([, [term, text]]) => `<div><dt>${esc(term)}</dt><dd>${esc(text)}</dd></div>`).join("");
    }
    return { init };
  })();
  const term = (key, text) => `<dfn class="term" data-term="${key}" tabindex="0">${esc(text || GLOSSARY[key][0])}</dfn>`;

  // =====================================================================
  // Alpha-5 and TLE formatting (a port of blindspot/tle.py, used for display)
  // =====================================================================
  const A5 = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const SIX = 100000;
  const ALPHA5_MAX = 339999;
  function alpha5Encode(n) {
    if (n < SIX) return String(n).padStart(5, "0");
    if (n > ALPHA5_MAX) return null;
    return A5[Math.floor(n / 10000) - 10] + String(n % 10000).padStart(4, "0");
  }
  function tleChecksum(line) {
    let total = 0;
    for (const ch of line.slice(0, 68)) { if (ch >= "0" && ch <= "9") total += Number(ch); else if (ch === "-") total += 1; }
    return total % 10;
  }
  function fmtEpoch(ms) {
    const d = new Date(ms);
    const start = Date.UTC(d.getUTCFullYear(), 0, 1);
    const doy = Math.round(((ms - start) / 86400000 + 1) * 1e8) / 1e8;
    return String(d.getUTCFullYear() % 100).padStart(2, "0") + doy.toFixed(8).padStart(12, "0");
  }
  function fmtAssumed(v) {
    if (Math.abs(v) >= 1) return null;
    return (v < 0 ? "-" : " ") + Math.abs(v).toFixed(8).slice(1);
  }
  function fmtExponent(v) {
    if (!v) return " 00000-0";
    let exp = Math.floor(Math.log10(Math.abs(v))) + 1;
    let mant = Math.round((Math.abs(v) / 10 ** exp) * 100000);
    if (mant >= 100000) { mant = Math.floor(mant / 10); exp += 1; }
    if (exp < -9 || exp > 9) return null;
    return (v < 0 ? "-" : " ") + String(mant).padStart(5, "0") + (exp < 0 ? "-" : "+") + Math.abs(exp);
  }
  function fmtIntl(id) {
    const t = String(id || "").trim();
    return (t.length >= 9 && t[4] === "-" ? `${t.slice(2, 4)}${t.slice(5, 8)}${t.slice(8)}` : t.replace("-", "")).padEnd(8).slice(0, 8);
  }
  // Returns [line1, line2] in Space-Track's Alpha-5 form, or null if the number can't be written as a TLE.
  function objectTle(o) {
    const sat = alpha5Encode(o.catnr);
    const dot = fmtAssumed(o.mmDot), ddot = fmtExponent(o.mmDdot), bstar = fmtExponent(o.bstar);
    if (!sat || dot === null || ddot === null || bstar === null || !Number.isFinite(o.epochMs)) return null;
    const l1 = `1 ${sat}U ${fmtIntl(o.objectId)} ${fmtEpoch(o.epochMs)} ${dot} ${ddot} ${bstar} 0 ${String(o.elset % 10000).padStart(4)}`;
    const l2 = `2 ${sat} ${o.inc.toFixed(4).padStart(8)} ${o.raanDeg.toFixed(4).padStart(8)} ${o.ecc.toFixed(7).slice(2)} `
      + `${o.argpDeg.toFixed(4).padStart(8)} ${o.maDeg.toFixed(4).padStart(8)} ${o.meanMotion.toFixed(8).padStart(11)}${String(o.rev % 100000).padStart(5)}`;
    if (l1.length !== 68 || l2.length !== 68) return null;
    return [l1 + tleChecksum(l1), l2 + tleChecksum(l2)];
  }
  // TLE line with VS Code-style colours per field; the catalog-number field is highlighted.
  function tleHtml(line) {
    const part = (cls, a, b) => `<span class="${cls}">${esc(line.slice(a, b))}</span>`;
    if (line[0] === "1") {
      return part("tk-line", 0, 1) + line.slice(1, 2) + part("tk-slot", 2, 7) + part("tk-class", 7, 8) + " "
        + part("tk-id", 9, 17) + " " + part("tk-epoch", 18, 32) + part("tk-dim", 32, 69);
    }
    return part("tk-line", 0, 1) + line.slice(1, 2) + part("tk-slot", 2, 7) + part("tk-elem", 7, 63) + part("tk-dim", 63, 69);
  }

  // =====================================================================
  // 1. The problem
  // =====================================================================
  const Overflow = (() => {
    const frame = $("#overflow-frame"), spill = $("#overflow-spill");
    const caption = $("#overflow-caption"), after = $("#overflow-after");
    let timers = [];
    const later = (fn, ms) => timers.push(setTimeout(fn, ms));
    const slots = (digits, fresh) => digits.split("").map((d) => `<span class="slot${fresh ? " is-new" : ""}">${d}</span>`).join("");
    function finalState() {
      spill.innerHTML = '<span class="slot">1</span>';
      frame.innerHTML = slots("00000");
      caption.textContent = "100000 needs six slots. The sixth digit doesn't fit.";
      after.classList.add("is-shown");
    }
    function play() {
      timers.forEach(clearTimeout); timers = [];
      if (REDUCED_MOTION) { finalState(); return; }
      after.classList.remove("is-shown");
      spill.innerHTML = "";
      [69997, 69998, 69999].forEach((n, i) => later(() => {
        frame.innerHTML = slots(String(n), true);
        caption.textContent = `#${n}`;
      }, i * 550));
      later(() => { caption.textContent = "70000–99999: reserved for temporary IDs"; }, 1750);
      later(() => {
        frame.innerHTML = slots("00000", true);
        spill.innerHTML = '<span class="slot">1</span>';
        caption.textContent = "100000 needs six slots. The sixth digit doesn't fit.";
      }, 3000);
      later(() => after.classList.add("is-shown"), 3900);
    }
    function init() {
      frame.innerHTML = slots("69997");
      $("#overflow-replay").addEventListener("click", play);
      if ("IntersectionObserver" in window && !REDUCED_MOTION) {
        const io = new IntersectionObserver((entries) => {
          if (entries.some((e) => e.isIntersecting)) { play(); io.disconnect(); }
        }, { threshold: 0.6 });
        io.observe($("#overflow"));
      } else {
        finalState();
      }
    }
    return { init, play };
  })();

  // "Type any catalog number": how each piece of software reads it.
  function renderTry() {
    const out = $("#try-out");
    const raw = $("#try-input").value.trim();
    $$("[data-try]").forEach((b) => b.classList.toggle("is-active", b.dataset.try === raw));
    if (!/^\d{1,9}$/.test(raw) || Number(raw) === 0) {
      out.innerHTML = '<p class="note">Type a whole number from 1 to 999999999.</p>';
      return;
    }
    const n = Number(raw);
    const a5 = alpha5Encode(n);
    const digits = String(n);
    const slotSpans = (text, { overflow = 0, letter = false } = {}) => {
      const chars = text.split("");
      const head = overflow ? `<span class="slots">${chars.slice(0, overflow).map((c) => `<span class="is-over">${c}</span>`).join("")}</span><span class="slots-gap"></span>` : "";
      return `${head}<span class="slots">${chars.slice(overflow).map((c, i) => `<span class="${letter && i === 0 && /[A-Z]/.test(c) ? "is-letter" : ""}">${c}</span>`).join("")}</span>`;
    };
    const rows = [];
    const row = (who, what) => rows.push(`<div class="read-row"><div class="read-row__who">${who}</div><div class="read-row__what">${what}</div></div>`);

    if (n < SIX) {
      row("TLE field (5 characters)", `${slotSpans(digits.padStart(5, "0"))}<span class="good">fits</span>`);
    } else {
      row("TLE field (5 characters)", `${slotSpans(digits, { overflow: digits.length - 5 })}<span class="red">${digits.length - 5} digit${digits.length > 6 ? "s" : ""} too many</span>`);
    }
    if (n >= SIX && a5) row(`${term("alpha5")} (Space-Track)`, `${slotSpans(a5, { letter: true })}<span class="note">${a5[0]} = ${A5.indexOf(a5[0]) + 10}, so ${a5} = ${n}</span>`);
    if (n > ALPHA5_MAX) row(`${term("alpha5")} (Space-Track)`, '<span class="red">can\'t be written at all: Alpha-5 stops at 339999. Only OMM can carry it.</span>');

    if (n >= 70000 && n < SIX) row("CelesTrak", '<span class="note">Reserved range: temporary IDs for objects not yet identified.</span>');
    else row("CelesTrak TLE files", n < SIX ? '<span class="good">included</span>' : `<span class="red">not published as TLE.</span> <span class="note">Only as ${term("omm")} (JSON, XML, CSV, KVN).</span>`);

    if (n < SIX) {
      row("python-sgp4 2.12–2.13", `<b class="mono">${n}</b> <span class="good">correct</span>`);
      row("python-sgp4 2.14+, Skyfield", `<b class="mono">${n}</b> <span class="good">correct</span>`);
      row("satellite.js (4.1.4–7.2.0)", `<b class="mono">"${digits.padStart(5, "0")}"</b> <span class="note">text, but converts to a number fine</span>`);
    } else if (a5) {
      row("python-sgp4 2.12–2.13", '<b class="mono red">0</b> <span class="red">wrong satellite, no error</span>');
      row("python-sgp4 2.14+, Skyfield", `<b class="mono">${n}</b> <span class="good">correct</span>`);
      row("satellite.js (4.1.4–7.2.0)", `<b class="mono">"${a5}"</b> <span class="red">text that isn't a number: lookups by ${n} fail</span>`);
    } else {
      row("Every TLE parser", '<span class="red">no TLE exists for this number</span>');
    }
    out.innerHTML = rows.join("") + (n >= SIX && a5
      ? '<p class="note">Library behaviour measured in our audit on #100000 (A0000); every six-digit number uses the same encoding.</p>' : "");
  }

  const SOURCES = {
    spaceReview: "https://thespacereview.com/article/3047/1",
    satnogsStations: "https://network.satnogs.org/stations/",
    satnogsDb: "https://community.libre.space/t/satnogs-db-release-1-79-1-80-1-81/15669",
    amsat: "https://www.amsat.se/2026/07/20/satellite-kepler-reaches-six-digit-numbers/",
    jsr: "https://www.planet4589.org/space/jsr/back/news.858.txt",
    gpconfForum: "https://community.libre.space/t/the-catalog-passed-99-999-in-july-a-test-corpus-for-tle-omm-parsers/15354",
    gpconf: "https://generalperturbations.com/",
    satjs187: "https://github.com/shashwatak/satellite-js/pull/187",
    gpredict446: "https://github.com/csete/gpredict/pull/446",
    celestrakFormats: "https://celestrak.org/NORAD/documentation/gp-data-formats.php",
  };

  function pinTotal(pinscan) {
    return pinscan ? pinscan.targets.reduce((sum, t) => sum + (t.repositories_pinned_below || 0), 0) : null;
  }

  function renderWhy(census, pinscan) {
    const pins = pinTotal(pinscan);
    const pinFact = pinscan
      ? `<div class="fact__n">${num(pins)}</div>
         <p>public GitHub projects pin ${list(pinscan.targets.map((t) => `${esc(t.display_name)} before ${esc(t.first_good_version)}`))}: versions that misread or can't load six-digit satellites.</p>
         <p class="src">GitHub code search, ${esc(niceDate(pinscan.generated_at))}. A lower bound: search is approximate and capped. <a href="#fixed">Details →</a></p>`
      : `<div class="fact__n fact__n--muted">Not measured yet</div>
         <p>How many public projects still pin a version that misreads six-digit satellites? The pin scan counts them with GitHub code search.</p>
         <p class="src">${LIVE ? "Needs a GitHub token: set GITHUB_TOKEN, then use “Scan GitHub for old pins” on the Fixed yet? page." : "Not included in this snapshot."}</p>`;
    $("#why-facts").innerHTML = `
      <article class="card fact">
        <div class="fact__n">18%</div>
        <p>of 178 CubeSats in Langer's failure database were <strong>dead on arrival</strong>: they never made contact after deployment. A team's first passes are spent finding its satellite, so that's when correct tracking data matters most.</p>
        <p class="src">${link(SOURCES.spaceReview, "The Space Review, 2016")}, on CubeSats launched up to mid-2014. Most of those failures were not caused by software.</p>
      </article>
      <article class="card fact">
        <div class="fact__n">313</div>
        <p><strong>SatNOGS volunteer ground stations</strong> were online, scheduling passes from public orbit data. SatNOGS moved its database to OMM and serves placeholder TLEs for tools that can't read Alpha-5.</p>
        <p class="src">${link(SOURCES.satnogsStations, "network.satnogs.org")} station API, counted 12 Dec 2026 · ${link(SOURCES.satnogsDb, "SatNOGS DB release notes")}</p>
      </article>
      <article class="card fact">${pinFact}</article>`;
    if (census) {
      $("#why-facts").insertAdjacentHTML("afterend", "");
    }
  }

  function renderTimeline(census, scorecard) {
    const gpredict = scorecard && (scorecard.libraries || []).find((l) => l.library === "gpredict");
    const gpredictText = gpredict && gpredict.status === "fix_merged"
      ? `Gpredict merges its Alpha-5 fix (${link(SOURCES.gpredict446, "PR #446")}), two weeks after the 2.7 release. As of our last check (${esc(niceDate(scorecard.generated_at))}) no release includes it.`
      : `Gpredict merges its Alpha-5 fix (${link(SOURCES.gpredict446, "PR #446")}), two weeks after the 2.7 release.`;
    const items = [
      ["tl--start", "11 Jul 2026", `<strong>SARAMAGO is catalogued as #100000.</strong> Space-Track tells users to check their TLE parsers and API queries. ${link(SOURCES.amsat, "AMSAT-SM")}`],
      ["", "July 2026", `<strong>The AMSAT News Service bulletin</strong> warns that tools assuming five digits need updating; AMSAT-SM reposts it on 20 July. ${link(SOURCES.amsat, "Source")}`],
      ["", "1 Aug 2026", `<strong>Jonathan's Space Report No. 858:</strong> “TLE format expired (sort of)”, with advice to move to the JSON format. ${link(SOURCES.jsr, "JSR 858")}`],
      ["", "22 Sep 2026", `<strong>gpconf</strong>, an independent parser test kit, is announced on the Libre Space forum; its author reports findings to eight libraries. ${link(SOURCES.gpconfForum, "Forum post")}`],
      ["", "28 Sep 2026", `<strong>satellite.js</strong> merges a helper to decode Alpha-5 IDs (${link(SOURCES.satjs187, "PR #187")}). Apps have to call it; the catalog number is still returned as text.`],
      ["", "14 Nov 2026", `<strong>${gpredictText}</strong>`],
      ["", "18 Nov 2026", `<strong>SatNOGS DB switches to OMM</strong> and stops storing TLEs. ${link(SOURCES.satnogsDb, "Release notes")}`],
      ["tl--now", `Today · day ${daysSinceHeadline()}`, `<strong>Still unsolved:</strong> old library versions that report the wrong satellite are still installable, satellite.js still hands back “A0000”, and no tested version warns about stale data${census ? `. ${num(census.blind_in_orbit)} objects in orbit now have six-digit numbers` : ""}. <a href="#fixed">See what's left →</a>`],
    ];
    $("#timeline").innerHTML = items.map(([cls, date, text]) => `<li class="tl ${cls}"><div class="tl__date">${esc(date)}</div><p class="tl__text">${text}</p></li>`).join("");
  }

  async function loadProblem() {
    const [census, scorecard, pinscan] = await Promise.all([tryData("census"), tryData("scorecard"), tryData("pinscan")]);
    renderWhy(census, pinscan);
    renderTimeline(census, scorecard);
  }

  // =====================================================================
  // Shared object details (sky-map panel and drawer)
  // =====================================================================
  const RE = 6378.137;
  const MU = 398600.4418;
  function orbitClass(o) {
    const perigee = o.a * (1 - o.e) - RE, apogee = o.a * (1 + o.e) - RE;
    if (o.e > 0.25) return "Highly elliptical";
    if (Math.abs(o.a - 42164) < 600 && o.e < 0.05) return "Geostationary";
    if (apogee < 2000) return "Low Earth orbit";
    if (perigee > 2000 && apogee < 35000) return "Medium Earth orbit";
    return "High orbit";
  }
  function slotsHtml(text, { overflow = false, letter = false } = {}) {
    const chars = String(text).split("");
    if (overflow && chars.length > 5) {
      return `<span class="slots">${chars.slice(0, chars.length - 5).map((c) => `<span class="is-over" title="Does not fit">${c}</span>`).join("")}</span>
        <span class="slots">${chars.slice(-5).map((c) => `<span>${c}</span>`).join("")}</span>`;
    }
    return `<span class="slots">${chars.map((c, k) => `<span class="${letter && k === 0 && /[A-Z]/.test(c) ? "is-letter" : ""}">${c}</span>`).join("")}</span>`;
  }

  function viewLine(v, catnr, a5) {
    const parts = [];
    if (v.alpha5 === "pass") parts.push(`<span class="view__ok">TLE ✓ reads #${catnr}</span>`);
    else if (v.alpha5 === "raw_id") parts.push(`<span class="view__warn">TLE: ID stays as text “${esc(a5 || "")}”</span>`);
    else if (v.alpha5 === "wrong_id") parts.push('<span class="view__bad">TLE ✗ wrong ID, no error</span>');
    else if (v.alpha5 === "crash") parts.push('<span class="view__bad">TLE ✗ crashes</span>');
    else parts.push(`<span class="view__bad">TLE ✗ ${esc(String(v.alpha5 || "fails").replace("_", " "))}</span>`);
    if (v.omm === "pass") parts.push('<span class="view__ok">OMM ✓</span>');
    else if (v.omm === "unsupported") parts.push('<span class="note">no OMM</span>');
    else if (v.omm) parts.push('<span class="view__bad">OMM ✗</span>');
    if (v.paired && v.paired.sgp4) parts.push(`<span class="note">with sgp4 ${esc(v.paired.sgp4)}</span>`);
    return parts.join(" · ");
  }

  function viewsBlock(views, auditTarget, six, catnr, a5) {
    if (!views.length) return `<p class="note">${LIVE ? "Run the library audit to see how each tool handles this." : "No audit results in this snapshot."}</p>`;
    if (!six) return '<p class="note">Every audited library version reads five-digit numbers correctly. The ISS is the control object in our audit.</p>';
    return `<div class="views">${views.map((lib) => `<div><div class="view__lib">${esc(lib.display_name)}</div>
      ${lib.versions.map((v) => `<div class="view__row"><span class="mono">${esc(v.version)}</span><span>${viewLine(v, catnr, a5)}</span></div>`).join("")}</div>`).join("")}</div>
      <p class="note">Measured on #${esc(auditTarget ? auditTarget.catalog_number : SIX)}; every six-digit object is encoded the same way.</p>`;
  }

  function ommHtml(o) {
    const rows = [["OBJECT_NAME", JSON.stringify(o.name)], ["OBJECT_ID", JSON.stringify(o.objectId || "")],
      ["EPOCH", JSON.stringify(String(o.epoch || "").replace("+00:00", ""))], ["NORAD_CAT_ID", String(o.catnr), true],
      ["MEAN_MOTION", String(o.meanMotion)], ["ECCENTRICITY", String(o.ecc)], ["INCLINATION", String(o.inc)]];
    return `{\n${rows.map(([k, v, hot]) => `  <span class="code-key">"${k}"</span>: <span class="${hot ? "code-hot" : v.startsWith('"') ? "code-str" : "code-num"}">${esc(v)}</span>`).join(",\n")},\n  <span class="tk-dim">…</span>\n}`;
  }

  // Full details for an object on the map (`o` from Sky) or limited details for a catalog row.
  function objectDetailHtml(o, { views = [], auditTarget = null, onMap = true, closeId = "", context = "panel" } = {}) {
    const six = o.catnr >= SIX;
    const a5 = alpha5Encode(o.catnr);
    const letterValue = a5 && six ? A5.indexOf(a5[0]) + 10 : null;
    const numberBlock = six ? `
      <div class="numbox">
        <div class="numbox__row">${slotsHtml(o.catnr, { overflow: true })}<span class="slots-label">six digits, five slots</span></div>
        ${a5 ? `<div class="numbox__row">${slotsHtml(a5, { letter: true })}<span class="slots-label">${term("alpha5")} form</span></div>
          <p class="note" style="margin:0">${esc(a5[0])} = ${letterValue}, so ${letterValue} × 10,000 + ${esc(a5.slice(1))} = ${o.catnr}. Tools must know this rule to read it.</p>`
          : '<p class="note" style="margin:0">Above the Alpha-5 range: only OMM can carry this number.</p>'}
      </div>` : `
      <div class="numbox"><div class="numbox__row">${slotsHtml(String(o.catnr).padStart(5, "0"))}<span class="slots-label">fits the five-character slot</span></div></div>`;

    let orbit = "";
    let code = "";
    if (onMap) {
      const perigee = o.perigee ?? o.a * (1 - o.e) - RE;
      const apogee = o.apogee ?? o.a * (1 + o.e) - RE;
      const periodMin = o.period ?? (2 * Math.PI / o.n) / 60;
      orbit = `
        <div class="detail__section"><h4 class="side-title">Right now${context === "panel" ? " (map clock)" : ""}</h4>
          <dl class="kv"><dt>Altitude</dt><dd data-live="alt">—</dd><dt>Over</dt><dd data-live="latlon">—</dd><dt>Speed</dt><dd data-live="speed">—</dd></dl></div>
        <div class="detail__section"><h4 class="side-title">Orbit</h4>
          <dl class="kv">
            <dt>Type</dt><dd>${esc(orbitClass(o))}</dd>
            <dt>Perigee – apogee</dt><dd>${num(perigee)} – ${num(apogee)} km</dd>
            <dt>Inclination</dt><dd>${num(o.inc, 1)}°</dd>
            <dt>Period</dt><dd>${num(periodMin, 1)} min</dd>
            <dt>Orbit data (${term("epoch")})</dt><dd>${esc(utc(o.epoch))}</dd>
            <dt>Data age</dt><dd>${num((Date.now() - o.epochMs) / 86400000, 1)} days</dd>
          </dl></div>`;
      const tle = objectTle(o);
      code = `<div class="detail__section"><h4 class="side-title">The same orbit, two formats</h4>
        ${tle ? `<pre class="codebox"><span class="codebox__label">${six ? "TLE, Alpha-5 form (Space-Track)" : "TLE"}</span>${tleHtml(tle[0])}\n${tleHtml(tle[1])}</pre>` : '<p class="note">No TLE can be written for this number.</p>'}
        <pre class="codebox"><span class="codebox__label">OMM (JSON, CelesTrak)</span>${ommHtml(o)}</pre>
        ${six ? '<p class="note" style="margin:0">CelesTrak doesn\'t publish this object as TLE at all. Rebuilt here from its OMM data.</p>' : ""}</div>`;
    }
    return `<div class="detail">
      <div class="detail__head">
        <h3 class="detail__name" ${context === "drawer" ? "" : ""}>${esc(o.name)}</h3>
        ${closeId ? `<button class="icon-btn" type="button" id="${closeId}" aria-label="Close details">×</button>` : ""}
      </div>
      <div class="detail__pills">
        ${six ? pill("six-digit · missing from TLE feeds", "six") : pill("five-digit · every tool sees it", "info")}
        ${o.type ? pill(o.type, "neutral") : ""}
      </div>
      <div class="detail__section"><h4 class="side-title">${term("catalog")}</h4>${numberBlock}</div>
      <div class="detail__section"><h4 class="side-title">Catalog facts</h4>
        <dl class="kv">
          <dt>${term("cospar")}</dt><dd>${esc(o.objectId || "—")}</dd>
          <dt>Owner</dt><dd>${esc(o.owner || "—")}</dd>
          <dt>Launched</dt><dd>${esc(o.launch || "—")}</dd>
        </dl></div>
      ${orbit}
      ${onMap ? "" : '<p class="note">Not in CelesTrak\'s active-satellite orbit data, so it isn\'t on the map (debris and rocket bodies usually aren\'t).</p>'}
      <div class="detail__section"><h4 class="side-title">How software sees it</h4>${viewsBlock(views, auditTarget, six, o.catnr, a5)}</div>
      ${code}
      <div class="detail__actions">
        ${LIVE && onMap ? '<button class="btn btn--primary" type="button" data-act="pass">Check next pass</button>' : ""}
        ${onMap ? `<button class="btn" type="button" data-act="${context === "drawer" ? "map" : "center"}">${context === "drawer" ? "Show on map" : "Center on map"}</button>` : ""}
      </div>
    </div>`;
  }

  // =====================================================================
  // 2. How many? — counter and the sky map
  // =====================================================================
  function countUp(el, target) {
    if (REDUCED_MOTION || !Number.isFinite(target)) { el.textContent = num(target); return; }
    const start = performance.now(), duration = 1300;
    const step = (now) => {
      const k = clamp((now - start) / duration, 0, 1);
      el.textContent = num(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function dailyHistory(history) {
    const byDay = new Map();
    (history || []).forEach((h) => { if (h && h.at) byDay.set(dateOnly(h.data_at || h.at), h); });
    return [...byDay.values()];
  }
  function sparkline(rawHistory) {
    const history = dailyHistory(rawHistory);
    if (history.length < 2) return "";
    const values = history.map((h) => h.blind_in_orbit);
    const min = Math.min(...values), max = Math.max(...values), span = max - min;
    const y = (v) => (span === 0 ? 30 : 54 - ((v - min) / span) * 48);
    const pts = values.map((v, i) => `${(i / (values.length - 1)) * 300},${y(v)}`).join(" ");
    return `<div class="card"><h3 class="h3">Trend (one point per download)</h3>
      <svg class="spark" viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label="Six-digit objects in orbit over time">
        <polyline points="${pts}" fill="none" stroke="#f5a524" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
      <p class="note">${num(values[0])} → ${num(values[values.length - 1])} across ${values.length} days (${dateOnly(history[0].at)} to ${dateOnly(history[history.length - 1].at)})</p></div>`;
  }

  function renderCensus(c) {
    const satcat = (c.data_sources || {}).satcat;
    dataChip($("#chip-scale"), { label: "CelesTrak data", iso: satcat ? satcat.fetched_at : c.generated_at, stale: !!(satcat && satcat.stale), href: "https://celestrak.org/satcat/", hrefText: "source" });
    const ratio = c.blind_in_orbit ? Math.round(c.tracked_in_orbit / c.blind_in_orbit) : null;
    $("#census-hero").innerHTML = `
      <div class="counter">
        <div class="card counter__main">
          <div class="counter__number" id="counter-number" aria-label="${num(c.blind_in_orbit)} objects">0</div>
          <p class="counter__label">objects in orbit have six-digit ${term("catalog", "catalog numbers")}: <strong>absent from CelesTrak's TLE feeds, and misread by parsers without Alpha-5 support.</strong></p>
          <p class="counter__context">${ratio ? `About <strong>1 in ${num(ratio)}</strong> of the ${num(c.tracked_in_orbit)} tracked objects in orbit` : ""} (${num(c.blind_share_pct, 2)}%), and every new one from now on.</p>
          <div class="counter__meta">
            ${pill(`data as of ${niceDate(satcat ? satcat.fetched_at : c.generated_at)}`, satcat && satcat.stale ? "bad" : "neutral")}
            <span class="note">Source: ${link("https://celestrak.org/satcat/", "CelesTrak SATCAT")} and ${link("https://celestrak.org/NORAD/elements/", "GP data")}</span>
          </div>
        </div>
        <div class="stats">
          <div class="stat"><div class="stat__value">${num(c.active_payloads_blind)}</div>
            <div class="stat__label">working satellites with six-digit numbers, of ${num(c.active_payloads_total)}</div></div>
          <div class="stat"><div class="stat__value">+${num(c.assigned_per_week, 1)}</div>
            <div class="stat__label">new six-digit numbers a week since 11 July</div></div>
          <div class="stat"><div class="stat__value mono">${esc(c.highest_catalog_number ?? "—")}</div>
            <div class="stat__label">highest catalog number so far</div></div>
          <div class="stat"><div class="stat__value">${num(daysSinceHeadline())}</div>
            <div class="stat__label">days since #100000</div></div>
        </div>
      </div>`;
    countUp($("#counter-number"), c.blind_in_orbit);

    const types = Object.entries(c.blind_by_type || {});
    const maxType = Math.max(1, ...types.map(([, n]) => n));
    const newest = c.newest_blind_objects || [];
    $("#census-body").innerHTML = `
      <div class="grid-2">
        <div class="card"><h3 class="h3">What has six-digit numbers</h3><div class="bars">
          ${types.length ? types.map(([label, n]) => `<div class="bar"><span>${esc(label)}</span>
            <span class="bar__track"><span class="bar__fill" style="width:${(n / maxType) * 100}%"></span></span>
            <span class="bar__n">${num(n)}</span></div>`).join("") : '<p class="note">No six-digit objects in orbit.</p>'}
        </div>
        <p class="note">Active count source: ${esc(c.active_source)}.${c.blind_analyst_range ? ` Includes ${num(c.blind_analyst_range)} analyst objects (270000+).` : ""}</p></div>
        ${sparkline(c.history) || `<div class="card"><h3 class="h3">Why the newest matter most</h3><p class="note">New satellites are the ones most likely to fail in their first days, and the volunteer stations that help find them often run free tools. A tool that can't read six-digit numbers drops exactly these.</p></div>`}
      </div>
      <div class="card"><h3 class="h3">Newest six-digit objects <span class="note">· click a row for details</span></h3>
        ${newest.length ? `<div class="table-wrap"><table>
          <thead><tr><th class="num">Catalog #</th><th>Name</th><th>${term("cospar")}</th><th>Type</th><th>Launched</th><th>Owner</th></tr></thead>
          <tbody>${newest.map((o) => `<tr class="is-clickable" tabindex="0" data-obj="${esc(o.catalog_number)}"><td class="num">${esc(o.catalog_number)}</td>
            <td>${esc(o.name)}</td><td class="mono">${esc(o.object_id)}</td><td>${esc(o.type)}</td><td>${esc(o.launch_date)}</td><td>${esc(o.owner)}</td></tr>`).join("")}
          </tbody></table></div>` : '<p class="note">None yet.</p>'}
      </div>`;
    $$("#census-body [data-obj]").forEach((tr) => {
      const open = () => Drawer.open(Number(tr.dataset.obj), newest.find((o) => String(o.catalog_number) === tr.dataset.obj));
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });
  }

  const Sky = (() => {
    const TWO_PI = Math.PI * 2;
    const COLORS = { six: "245,165,36", five: "110,168,255", sel: "79,209,197" };
    const VIEW_DEFAULT = { yaw: -0.5, pitch: 0.42, radius: 12500 };
    const LABELLED = new Set([100000, 25544]);
    const canvas = $("#sky-canvas");
    const ctx = canvas.getContext("2d");
    const stage = $("#sky-stage");
    const panel = $("#sky-panel");
    const tooltip = $("#sky-tooltip");

    let W = 0, H = 0, DPR = 1;
    let objs = [];
    let byNumber = new Map();
    let pos = new Float64Array(0), scr = new Float32Array(0), onScreen = new Uint8Array(0);
    let views = [], auditTarget = null, counts = {};
    const view = { ...VIEW_DEFAULT, targetRadius: VIEW_DEFAULT.radius };
    let fly = null, mode = "all", playing = !REDUCED_MOTION, speed = 60, simTime = Date.now(), lastFrame = 0;
    let selected = -1, hovered = -1, active = false, ready = false, rafId = 0;
    let lastPanelUpdate = 0, lastClockUpdate = 0;
    const pointers = new Map();
    let drag = null, pinchStart = null;
    let readyResolve;
    const readyPromise = new Promise((r) => { readyResolve = r; });

    // ---------- orbital mechanics (two-body: good enough to animate, not to point an antenna) ----------
    function prepare(row, fields) {
      const f = (name) => row[fields[name]];
      const n = Number(f("mean_motion")) * TWO_PI / 86400;
      const e = Number(f("eccentricity"));
      const a = Math.cbrt(MU / (n * n));
      const i = Number(f("inclination")) * DEG, raan = Number(f("ra_of_asc_node")) * DEG, w = Number(f("arg_of_pericenter")) * DEG;
      const cO = Math.cos(raan), sO = Math.sin(raan), cw = Math.cos(w), sw = Math.sin(w), ci = Math.cos(i), si = Math.sin(i);
      const catnr = Number(f("catalog_number"));
      const numOr = (name, d) => (fields[name] === undefined ? d : Number(f(name)) || d);
      return {
        catnr, name: f("name") || `#${catnr}`, objectId: f("object_id"), alpha5: f("alpha5"), type: f("type"),
        owner: f("owner"), launch: f("launch_date"), epoch: f("epoch"), epochMs: Date.parse(f("epoch")),
        inc: Number(f("inclination")), ecc: e, meanMotion: Number(f("mean_motion")),
        raanDeg: Number(f("ra_of_asc_node")), argpDeg: Number(f("arg_of_pericenter")), maDeg: Number(f("mean_anomaly")),
        bstar: numOr("bstar", 0), mmDot: numOr("mean_motion_dot", 0), mmDdot: numOr("mean_motion_ddot", 0),
        elset: numOr("element_set_no", 999), rev: numOr("rev_at_epoch", 0),
        apogee: f("apogee_km"), perigee: f("perigee_km"), period: f("period_min"),
        six: catnr >= SIX, n, e, a, b: a * Math.sqrt(1 - e * e), M0: Number(f("mean_anomaly")) * DEG,
        Px: cO * cw - sO * sw * ci, Py: sO * cw + cO * sw * ci, Pz: sw * si,
        Qx: -cO * sw - sO * cw * ci, Qy: -sO * sw + cO * cw * ci, Qz: cw * si,
        alpha: 1, search: `${String(f("name") || "").toLowerCase()} ${catnr} ${String(f("alpha5") || "").toLowerCase()}`,
      };
    }
    function solveKepler(M, e) {
      let E = e < 0.8 ? M : Math.PI;
      for (let k = 0; k < 10; k += 1) {
        const f = E - e * Math.sin(E) - M;
        E -= f / (1 - e * Math.cos(E));
        if (Math.abs(f) < 1e-10) break;
      }
      return E;
    }
    function eci(o, t, out, off) {
      let M = (o.M0 + o.n * ((t - o.epochMs) / 1000)) % TWO_PI;
      if (M < 0) M += TWO_PI;
      const E = solveKepler(M, o.e);
      const xp = o.a * (Math.cos(E) - o.e), yp = o.b * Math.sin(E);
      out[off] = o.Px * xp + o.Qx * yp;
      out[off + 1] = o.Py * xp + o.Qy * yp;
      out[off + 2] = o.Pz * xp + o.Qz * yp;
    }
    const gmst = (t) => ((((280.46061837 + 360.98564736629 * (t / 86400000 + 2440587.5 - 2451545.0)) % 360) + 360) % 360) * DEG;
    // Altitude, latitude, longitude and speed of an object at time t (ms).
    function liveState(o, t) {
      const p = new Float64Array(3);
      eci(o, t, p, 0);
      const r = Math.hypot(p[0], p[1], p[2]);
      let lon = (Math.atan2(p[1], p[0]) - gmst(t)) / DEG;
      lon = ((lon + 540) % 360) - 180;
      const lat = Math.atan2(p[2], Math.hypot(p[0], p[1])) / DEG;
      return { alt: r - RE, lat, lon, speed: Math.sqrt(MU * (2 / r - 1 / o.a)) };
    }
    function fillLive(root, o, t) {
      const s = liveState(o, t);
      const set = (key, text) => { const el = root.querySelector(`[data-live="${key}"]`); if (el) el.textContent = text; };
      set("alt", `${num(s.alt)} km`);
      set("latlon", `${num(Math.abs(s.lat), 1)}°${s.lat >= 0 ? "N" : "S"} ${num(Math.abs(s.lon), 1)}°${s.lon >= 0 ? "E" : "W"}`);
      set("speed", `${num(s.speed, 2)} km/s`);
    }

    // ---------- view transform ----------
    let cyw = 1, syw = 0, cp = 1, sp = 0, scale = 1, cx = 0, cy = 0;
    function updateViewTransform() {
      cyw = Math.cos(view.yaw); syw = Math.sin(view.yaw); cp = Math.cos(view.pitch); sp = Math.sin(view.pitch);
      scale = Math.min(W, H) / 2 / view.radius;
      cx = W / 2; cy = H / 2;
    }
    function project(x, y, z, out, off) {
      const x1 = x * cyw - y * syw;
      const y1 = x * syw + y * cyw;
      const y2 = y1 * cp - z * sp;
      const z2 = y1 * sp + z * cp;
      out[off] = cx + x1 * scale;
      out[off + 1] = cy - z2 * scale;
      out[off + 2] = y2;
      return x1 * x1 + z2 * z2;
    }
    const tmp3 = new Float64Array(3);
    const tmpS = new Float32Array(3);

    function resize() {
      const rect = stage.getBoundingClientRect();
      DPR = Math.min(window.devicePixelRatio || 1, 2);
      W = Math.max(rect.width, 1); H = Math.max(rect.height, 1);
      canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      if (ready && !rafId) drawFrame(performance.now(), true);
    }

    // ---------- drawing ----------
    function drawEarth(g) {
      const r = RE * scale;
      const glow = ctx.createRadialGradient(cx, cy, r * 0.92, cx, cy, r * 1.3);
      glow.addColorStop(0, "rgba(110,168,255,0.30)");
      glow.addColorStop(1, "rgba(110,168,255,0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(cx, cy, r * 1.3, 0, TWO_PI); ctx.fill();
      const body = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
      body.addColorStop(0, "#1f4f8c");
      body.addColorStop(0.55, "#0f2a4d");
      body.addColorStop(1, "#06111f");
      ctx.fillStyle = body;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, TWO_PI); ctx.fill();
      ctx.lineWidth = 1;
      const line = (points, alpha) => {
        ctx.strokeStyle = `rgba(173,206,255,${alpha})`;
        ctx.beginPath();
        let pen = false;
        for (const [lat, lon] of points) {
          const la = lat * DEG, lo = lon * DEG + g;
          project(RE * Math.cos(la) * Math.cos(lo), RE * Math.cos(la) * Math.sin(lo), RE * Math.sin(la), tmpS, 0);
          if (tmpS[2] < 0) { if (pen) ctx.lineTo(tmpS[0], tmpS[1]); else ctx.moveTo(tmpS[0], tmpS[1]); pen = true; } else pen = false;
        }
        ctx.stroke();
      };
      for (let lat = -60; lat <= 60; lat += 30) line(Array.from({ length: 73 }, (_, k) => [lat, k * 5]), lat === 0 ? 0.22 : 0.08);
      for (let lon = 0; lon < 360; lon += 30) line(Array.from({ length: 37 }, (_, k) => [-90 + k * 5, lon]), 0.08);
      ctx.strokeStyle = "rgba(173,206,255,0.4)";
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, TWO_PI); ctx.stroke();
    }
    function drawPoints(front) {
      for (const wantSix of [false, true]) {
        const color = wantSix ? COLORS.six : COLORS.five;
        const radius = wantSix ? 1.9 : 1.5;
        for (let i = 0; i < objs.length; i += 1) {
          const o = objs[i];
          if (o.six !== wantSix || !onScreen[i] || o.alpha < 0.02) continue;
          if ((scr[i * 3 + 2] < 0) !== front) continue;
          const x = scr[i * 3], y = scr[i * 3 + 1];
          const a = o.alpha * (front ? 1 : 0.55);
          if (wantSix) {
            ctx.fillStyle = `rgba(${color},${a * 0.13})`;
            ctx.beginPath(); ctx.arc(x, y, radius * 2.1, 0, TWO_PI); ctx.fill();
          }
          ctx.fillStyle = `rgba(${color},${a * (wantSix ? 1 : 0.8)})`;
          ctx.beginPath(); ctx.arc(x, y, radius, 0, TWO_PI); ctx.fill();
        }
      }
    }
    function drawOrbit(i, front) {
      const o = objs[i];
      const periodMs = (TWO_PI / o.n) * 1000;
      const steps = 180;
      ctx.lineWidth = front ? 1.6 : 1;
      ctx.strokeStyle = `rgba(${COLORS.sel},${front ? 0.85 : 0.25})`;
      ctx.setLineDash(front ? [] : [3, 4]);
      ctx.beginPath();
      let pen = false;
      for (let k = 0; k <= steps; k += 1) {
        eci(o, simTime + (k / steps) * periodMs, tmp3, 0);
        const d2 = project(tmp3[0], tmp3[1], tmp3[2], tmpS, 0);
        const hidden = tmpS[2] > 0 && d2 < RE * RE;
        if (!hidden && (tmpS[2] < 0) === front) { if (pen) ctx.lineTo(tmpS[0], tmpS[1]); else ctx.moveTo(tmpS[0], tmpS[1]); pen = true; } else pen = false;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    function drawMarkers(now) {
      if (hovered >= 0 && hovered !== selected && onScreen[hovered]) {
        ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(scr[hovered * 3], scr[hovered * 3 + 1], 6, 0, TWO_PI); ctx.stroke();
      }
      if (selected >= 0 && onScreen[selected]) {
        const pulse = REDUCED_MOTION ? 0 : (Math.sin(now / 300) + 1) * 2;
        const x = scr[selected * 3], y = scr[selected * 3 + 1];
        ctx.strokeStyle = `rgba(${COLORS.sel},1)`; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 7 + pulse, 0, TWO_PI); ctx.stroke();
        ctx.fillStyle = `rgba(${COLORS.sel},1)`;
        ctx.beginPath(); ctx.arc(x, y, 2.6, 0, TWO_PI); ctx.fill();
      }
      ctx.font = "600 11px ui-monospace, Menlo, Consolas, monospace";
      for (const n of LABELLED) {
        const i = byNumber.get(n);
        if (i === undefined || !onScreen[i] || objs[i].alpha < 0.3 || i === selected) continue;
        const x = scr[i * 3], y = scr[i * 3 + 1];
        ctx.strokeStyle = "rgba(233,237,246,0.4)"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x + 16, y - 16); ctx.stroke();
        ctx.fillStyle = `rgba(${objs[i].six ? COLORS.six : COLORS.five},${objs[i].alpha})`;
        ctx.fillText(n === 100000 ? "#100000 SARAMAGO" : "#25544 ISS", x + 19, y - 18);
      }
    }
    const targetAlpha = (o) => (mode === "legacy" ? (o.six ? 0 : 1) : mode === "six" ? (o.six ? 1 : 0.07) : 1);

    function drawFrame(now, still = false) {
      const dt = lastFrame ? clamp((now - lastFrame) / 1000, 0, 0.1) : 0;
      lastFrame = now;
      if (playing && !still) simTime += dt * 1000 * speed;
      if (fly) {
        const k = clamp((now - fly.start) / fly.duration, 0, 1);
        const e = 1 - Math.pow(1 - k, 3);
        view.yaw = fly.fromYaw + (fly.toYaw - fly.fromYaw) * e;
        view.pitch = fly.fromPitch + (fly.toPitch - fly.fromPitch) * e;
        if (k >= 1) fly = null;
      }
      view.radius += (view.targetRadius - view.radius) * (still ? 1 : clamp(dt * 8, 0, 1));
      updateViewTransform();
      const fade = still ? 1 : clamp(dt * 5, 0, 1);
      const R2 = RE * RE;
      for (let i = 0; i < objs.length; i += 1) {
        const o = objs[i];
        o.alpha += (targetAlpha(o) - o.alpha) * fade;
        eci(o, simTime, pos, i * 3);
        const d2 = project(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], scr, i * 3);
        onScreen[i] = scr[i * 3 + 2] > 0 && d2 < R2 ? 0 : 1;
      }
      ctx.clearRect(0, 0, W, H);
      const g = gmst(simTime);
      if (selected >= 0) drawOrbit(selected, false);
      drawPoints(false);
      drawEarth(g);
      if (selected >= 0) drawOrbit(selected, true);
      drawPoints(true);
      drawMarkers(now);
      if (now - lastClockUpdate > 250) {
        lastClockUpdate = now;
        $("#sky-clock").textContent = `${new Date(simTime).toISOString().slice(0, 19).replace("T", " ")} UTC`;
      }
      if (selected >= 0 && now - lastPanelUpdate > 500) { lastPanelUpdate = now; fillLive(panel, objs[selected], simTime); }
    }
    function loop(now) { drawFrame(now); rafId = active ? requestAnimationFrame(loop) : 0; }
    function startLoop() { if (!rafId && active && ready) { lastFrame = 0; rafId = requestAnimationFrame(loop); } }
    const redraw = () => { if (!rafId && ready) drawFrame(performance.now(), true); };

    // ---------- picking & interaction ----------
    function pick(x, y, radius = 11) {
      let best = -1, bestD = radius * radius;
      for (let i = 0; i < objs.length; i += 1) {
        if (!onScreen[i] || objs[i].alpha < 0.5) continue;
        const dx = scr[i * 3] - x, dy = scr[i * 3 + 1] - y;
        const d = dx * dx + dy * dy - (scr[i * 3 + 2] < 0 ? 4 : 0) - (objs[i].six ? 2 : 0);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    }
    function localPoint(event) {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }
    function showTooltip(i, p) {
      if (i < 0) { tooltip.hidden = true; return; }
      const o = objs[i];
      tooltip.innerHTML = `${esc(o.name)} <span class="mono${o.six ? "" : " is-five"}">#${o.catnr}</span>`;
      tooltip.style.left = `${Math.max(0, Math.min(p.x, W - 190))}px`;
      tooltip.style.top = `${p.y}px`;
      tooltip.hidden = false;
    }
    const hideHint = () => $("#sky-hint").classList.add("is-hidden");
    const zoomBy = (factor) => { view.targetRadius = clamp(view.targetRadius * factor, 7200, 60000); startLoop(); redraw(); };

    function bindInteraction() {
      canvas.addEventListener("pointerdown", (event) => {
        try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* synthetic or released pointer */ }
        pointers.set(event.pointerId, localPoint(event));
        if (pointers.size === 1) drag = { ...localPoint(event), moved: false, yaw: view.yaw, pitch: view.pitch };
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinchStart = { dist: Math.hypot(a.x - b.x, a.y - b.y), radius: view.targetRadius };
          drag = null;
        }
      });
      canvas.addEventListener("pointermove", (event) => {
        const p = localPoint(event);
        if (pointers.has(event.pointerId)) pointers.set(event.pointerId, p);
        if (pinchStart && pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          view.targetRadius = clamp(pinchStart.radius * (pinchStart.dist / Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1)), 7200, 60000);
          return;
        }
        if (drag) {
          const dx = p.x - drag.x, dy = p.y - drag.y;
          if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; canvas.classList.add("is-dragging"); fly = null; hideHint(); }
          if (drag.moved) {
            view.yaw = drag.yaw + dx * 0.006;
            view.pitch = clamp(drag.pitch + dy * 0.006, -1.45, 1.45);
            redraw();
            tooltip.hidden = true;
          }
          return;
        }
        const i = pick(p.x, p.y);
        if (i !== hovered) { hovered = i; redraw(); }
        canvas.classList.toggle("is-hovering", i >= 0);
        showTooltip(i, p);
      });
      const end = (event) => {
        const p = localPoint(event);
        const wasClick = drag && !drag.moved && pointers.size === 1;
        pointers.delete(event.pointerId);
        if (pointers.size < 2) pinchStart = null;
        canvas.classList.remove("is-dragging");
        if (wasClick) {
          const i = pick(p.x, p.y, event.pointerType === "touch" ? 20 : 11);
          if (i >= 0) { select(i, { flyTo: false }); hideHint(); }
        }
        drag = null;
      };
      canvas.addEventListener("pointerup", end);
      canvas.addEventListener("pointercancel", (event) => { pointers.delete(event.pointerId); drag = null; pinchStart = null; });
      canvas.addEventListener("pointerleave", () => { if (!drag) { hovered = -1; tooltip.hidden = true; } });
      // Plain scrolling scrolls the page; Ctrl/⌘ + scroll (and trackpad pinch, which sets ctrlKey) zooms.
      canvas.addEventListener("wheel", (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        view.targetRadius = clamp(view.targetRadius * Math.exp(event.deltaY * 0.0012), 7200, 60000);
        hideHint();
        redraw();
      }, { passive: false });
      canvas.addEventListener("keydown", (event) => {
        const keys = { ArrowLeft: [-0.08, 0], ArrowRight: [0.08, 0], ArrowUp: [0, -0.08], ArrowDown: [0, 0.08] };
        if (keys[event.key]) {
          event.preventDefault(); fly = null;
          view.yaw += keys[event.key][0];
          view.pitch = clamp(view.pitch + keys[event.key][1], -1.45, 1.45);
        } else if (event.key === "+" || event.key === "=") { zoomBy(1 / 1.25); }
        else if (event.key === "-" || event.key === "_") { zoomBy(1.25); }
        else if (event.key === "Escape" && selected >= 0) { event.preventDefault(); deselect(); }
        else return;
        hideHint();
        redraw();
      });
      $("#sky-zoom-in").addEventListener("click", () => zoomBy(1 / 1.35));
      $("#sky-zoom-out").addEventListener("click", () => zoomBy(1.35));
      $("#sky-reset").addEventListener("click", () => { flyToAngles(VIEW_DEFAULT.yaw, VIEW_DEFAULT.pitch); view.targetRadius = VIEW_DEFAULT.radius; });
      $("#sky-play").addEventListener("click", () => setPlaying(!playing));
      $("#sky-speed").addEventListener("change", (event) => { speed = Number(event.target.value) || 60; });
      $$("[data-view]").forEach((btn) => btn.addEventListener("click", () => setMode(btn.dataset.view)));
      new ResizeObserver(resize).observe(stage);
    }

    function setPlaying(value) {
      playing = value;
      $(".sky__time").classList.toggle("is-paused", !playing);
      $("#sky-play").setAttribute("aria-label", playing ? "Pause animation" : "Play animation");
    }
    function setMode(next) {
      mode = next;
      $$("[data-view]").forEach((btn) => {
        const on = btn.dataset.view === mode;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-checked", String(on));
      });
      const note = $("#sky-legacy-note");
      if (mode === "legacy") {
        const broken = [];
        views.forEach((lib) => lib.versions.forEach((v) => { if (v.alpha5 === "wrong_id") broken.push(`${lib.display_name} ${v.version}`); }));
        note.innerHTML = `<strong>${num(counts.six_digit_shown)} satellites just disappeared.</strong> This is the sky in a tool that reads only CelesTrak's TLE files, or a parser without Alpha-5 support${broken.length ? ` such as ${esc(list(broken.slice(0, 2)))}` : ""}. No error. No warning.`;
        note.hidden = false;
        if (selected >= 0 && objs[selected].six) deselect();
      } else {
        note.hidden = true;
      }
      renderLegend();
      startLoop();
    }
    function flyToAngles(yaw, pitch) {
      let delta = (yaw - view.yaw) % TWO_PI;
      if (delta > Math.PI) delta -= TWO_PI;
      if (delta < -Math.PI) delta += TWO_PI;
      fly = { start: performance.now(), duration: REDUCED_MOTION ? 1 : 900, fromYaw: view.yaw, toYaw: view.yaw + delta,
              fromPitch: view.pitch, toPitch: clamp(pitch, -1.45, 1.45) };
      startLoop();
      if (!active) { fly = null; view.yaw += delta; view.pitch = clamp(pitch, -1.45, 1.45); }
    }
    function flyToObject(i) {
      eci(objs[i], simTime, tmp3, 0);
      const [x, y, z] = tmp3;
      flyToAngles(Math.atan2(-x, -y), Math.atan2(z, Math.hypot(x, y)));
      const r = Math.hypot(x, y, z);
      if (r * 1.3 > view.targetRadius) view.targetRadius = clamp(r * 1.35, 7200, 60000);
    }

    // ---------- side panel ----------
    function renderLegend() {
      $("#sky-legend").innerHTML = `
        <div class="legend-row"><span class="legend-dot legend-dot--six"></span>Six-digit <b>${mode === "legacy" ? "hidden" : num(counts.six_digit_shown)}</b></div>
        <div class="legend-row"><span class="legend-dot legend-dot--five"></span>Five-digit sample <b>${mode === "six" ? "dimmed" : num(counts.five_digit_shown)}</b></div>
        <div class="legend-row"><span class="legend-dot legend-dot--sel"></span>Selected</div>`;
    }
    function listButton(i, note) {
      const o = objs[i];
      return `<li><button type="button" data-sat="${i}"><span class="legend-dot ${o.six ? "legend-dot--six" : "legend-dot--five"}"></span>
        <span class="name">${esc(o.name)}${note ? ` <span class="note">· ${esc(note)}</span>` : ""}</span><span class="num">${o.catnr}</span></button></li>`;
    }
    const bindListButtons = (root) => $$("[data-sat]", root).forEach((btn) => btn.addEventListener("click", () => select(Number(btn.dataset.sat))));

    function renderOverview() {
      const spotlight = [];
      if (byNumber.has(100000)) spotlight.push([byNumber.get(100000), "first six-digit"]);
      if (byNumber.has(25544)) spotlight.push([byNumber.get(25544), "every tool sees it"]);
      const newest = objs.map((o, i) => [o.catnr, i]).filter(([n]) => n >= SIX && n < 270000)
        .sort((a, b) => b[0] - a[0]).slice(0, 5).map(([, i]) => [i, "newest"]);
      const pct = counts.active_total ? (counts.six_digit_active / counts.active_total) * 100 : 0;
      panel.innerHTML = `
        <h3 class="side-title">Find a satellite</h3>
        <label class="visually-hidden" for="sky-search">Search by name or catalog number</label>
        <input id="sky-search" class="input" type="search" placeholder="Name or number, e.g. STARLINK" autocomplete="off">
        <ul class="sat-list" id="sky-results"></ul>
        <h3 class="side-title">Start here</h3>
        <ul class="sat-list">${spotlight.concat(newest).map(([i, note]) => listButton(i, note)).join("")}</ul>
        <p class="side-copy"><strong class="tx-six">${num(counts.six_digit_active)}</strong> of ${num(counts.active_total)} working satellites
          (${num(pct, 1)}%) have six-digit numbers. All of them are on the map, with a sample of
          <strong class="tx-five">${num(counts.five_digit_shown)}</strong> older ones for comparison.</p>
        <button class="btn" type="button" id="try-legacy">See it as old software does →</button>`;
      bindListButtons(panel);
      $("#try-legacy").addEventListener("click", () => setMode("legacy"));
      const input = $("#sky-search"), results = $("#sky-results");
      input.addEventListener("input", () => {
        const q = input.value.trim().toLowerCase();
        if (!q) { results.innerHTML = ""; return; }
        const hits = [];
        for (let i = 0; i < objs.length && hits.length < 8; i += 1) if (objs[i].search.includes(q)) hits.push(i);
        results.innerHTML = hits.length ? hits.map((i) => listButton(i)).join("")
          : `<li class="note" style="padding:6px 8px">No satellite on the map matches “${esc(input.value.trim())}”.</li>`;
        bindListButtons(results);
      });
      input.addEventListener("keydown", (event) => { if (event.key === "Enter") { const first = results.querySelector("[data-sat]"); if (first) first.click(); } });
    }

    function renderDetail(i) {
      const o = objs[i];
      panel.innerHTML = objectDetailHtml(o, { views, auditTarget, closeId: "sky-close", context: "panel" })
        + '<button class="link-btn" type="button" id="sky-back">← All satellites</button>';
      $("#sky-close").addEventListener("click", deselect);
      $("#sky-back").addEventListener("click", deselect);
      const center = panel.querySelector('[data-act="center"]');
      if (center) center.addEventListener("click", () => flyToObject(i));
      const pass = panel.querySelector('[data-act="pass"]');
      if (pass) pass.addEventListener("click", () => Dish.openFor(o.catnr));
      fillLive(panel, o, simTime);
    }
    function select(i, { flyTo = true } = {}) {
      if (i < 0 || i >= objs.length) return;
      if (mode === "legacy" && objs[i].six) setMode("all");
      selected = i;
      renderDetail(i);
      if (flyTo) flyToObject(i);
      startLoop();
      redraw();
      if (window.matchMedia("(max-width: 1100px)").matches) panel.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
    }
    function deselect() { selected = -1; renderOverview(); redraw(); }

    function load(sky) {
      const fields = Object.fromEntries((sky.fields || []).map((name, k) => [name, k]));
      objs = (sky.objects || []).map((row) => prepare(row, fields)).filter((o) => Number.isFinite(o.a) && Number.isFinite(o.epochMs));
      byNumber = new Map(objs.map((o, i) => [o.catnr, i]));
      pos = new Float64Array(objs.length * 3);
      scr = new Float32Array(objs.length * 3);
      onScreen = new Uint8Array(objs.length);
      views = sky.library_views || [];
      auditTarget = sky.audit_target || null;
      counts = { ...sky.counts, six_digit_shown: objs.filter((o) => o.six).length, five_digit_shown: objs.filter((o) => !o.six).length };
      ready = true;
      $("#sky-loading").classList.add("is-done");
      renderLegend();
      renderOverview();
      resize();
      setPlaying(playing);
      startLoop();
      readyResolve(true);
    }
    async function init() {
      bindInteraction();
      try {
        load(await getData("sky"));
      } catch (err) {
        $("#sky-loading").classList.add("is-done");
        panel.innerHTML = err.status === 404
          ? `<div class="state"><h3>${LIVE ? "No sky map yet" : "Not included in this snapshot"}</h3><p>${esc(LIVE ? "Re-download the catalog to build it." : "This report was exported without the sky map.")}</p></div>`
          : `<div class="state state--error"><h3>Couldn't load the sky map</h3><p>${esc(err.message)}</p></div>`;
        readyResolve(false);
      }
    }
    function setActive(on) { active = on; if (on) { resize(); startLoop(); } }
    function selectByNumber(n) {
      const i = byNumber.get(Number(n));
      if (i === undefined) return false;
      select(i);
      return true;
    }
    return {
      init, setActive, selectByNumber, ready: readyPromise, fillLive,
      get: (n) => { const i = byNumber.get(Number(n)); return i === undefined ? null : objs[i]; },
      context: () => ({ views, auditTarget }),
    };
  })();

  // Object details as a side panel (desktop) or bottom sheet (phones), used from tables.
  const Drawer = (() => {
    const root = $("#drawer"), body = $("#drawer-body");
    let timer = 0, returnFocus = null;
    function close() {
      root.hidden = true; clearInterval(timer);
      if (returnFocus && returnFocus.focus) returnFocus.focus({ preventScroll: true });
    }
    async function open(catnr, row) {
      returnFocus = document.activeElement;
      await Sky.ready;
      const o = Sky.get(catnr);
      const { views, auditTarget } = Sky.context();
      const item = o || { catnr, name: row ? row.name : `#${catnr}`, objectId: row && row.object_id, type: row && row.type,
                         owner: row && row.owner, launch: row && row.launch_date };
      $("#drawer-title").textContent = `#${catnr}`;
      body.innerHTML = objectDetailHtml(item, { views, auditTarget, onMap: !!o, context: "drawer" });
      root.hidden = false;
      $("#drawer-close").focus();
      clearInterval(timer);
      if (o) {
        Sky.fillLive(body, o, Date.now());
        timer = setInterval(() => Sky.fillLive(body, o, Date.now()), 1000);
        const map = body.querySelector('[data-act="map"]');
        if (map) map.addEventListener("click", () => { close(); showTab("scale"); Sky.selectByNumber(catnr); $("#sky").scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth" }); });
        const pass = body.querySelector('[data-act="pass"]');
        if (pass) pass.addEventListener("click", () => { close(); Dish.openFor(catnr); });
      }
    }
    function init() {
      $("#drawer-close").addEventListener("click", close);
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !root.hidden) close(); });
    }
    return { init, open, close };
  })();

  // =====================================================================
  // 3. Which software breaks?
  // =====================================================================
  const VERDICT = { sees: ["Sees it", "good"], partial: ["Partly", "partial"], blind: ["Blind", "bad"], harness_error: ["Harness error", "neutral"] };
  const CHECK = { pass: ["pass", "good"], raw_id: ["raw ID", "partial"], wrong_id: ["wrong ID", "bad"], bad_orbit: ["bad orbit", "bad"],
                  crash: ["crash", "bad"], unsupported: ["unsupported", "neutral"], not_tested: ["not tested", "neutral"] };
  const checkPill = (value) => pill(...(CHECK[value] || [value, "neutral"]));
  const versionKey = (v) => String(v).split(/[.\-+]/).map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
  const cmpVersion = (a, b) => {
    const x = versionKey(a), y = versionKey(b);
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
    return 0;
  };
  let AUDIT = null;

  function renderAudit(a) {
    AUDIT = a;
    dataChip($("#chip-software"), { label: "Libraries tested", iso: a.generated_at });
    const el = $("#audit-body");
    const ok = (a.runs || []).filter((r) => r.status === "ok");
    const target = a.target || {};
    const silent = ok.filter((r) => r.result.silent_failure).sort((x, y) => cmpVersion(x.version, y.version));
    const fixed = silent.length ? ok.filter((r) => r.library === silent[0].library && r.result.alpha5 === "pass").sort((x, y) => cmpVersion(x.version, y.version))[0] : null;
    const warn = ok.filter((r) => r.result.stale_warning).length;
    const raw = ok.filter((r) => r.result.alpha5 === "raw_id");

    const callout = silent.length && fixed ? `
      <div class="card callout">
        <h3 class="callout__title">No error. <span>Wrong satellite.</span></h3>
        <p class="note" style="margin:0">The same TLE line for #${esc(target.catalog_number)} (${esc(target.name)}), loaded by two versions of the same library:</p>
        <pre class="tle">${(a.target_tle || []).map(tleHtml).join("\n")}</pre>
        <div class="compare">
          <div class="compare__side compare__side--bad">
            <span class="compare__lib">${esc(silent[0].display_name)} ${esc(silent.map((r) => r.version).join(" and "))}</span>
            <span class="compare__out">satellite ${esc(JSON.stringify(silent[0].result.alpha5_satnum_seen))}</span>
            <span class="note">No exception, no warning. Code that looks satellites up by number gets the wrong one, or nothing.</span>
          </div>
          <div class="compare__side compare__side--good">
            <span class="compare__lib">${esc(fixed.display_name)} ${esc(fixed.version)}</span>
            <span class="compare__out">satellite ${esc(target.catalog_number)}</span>
            <span class="note">Decodes Alpha-5. Released ${esc(fixed.version)}; older versions are still installable.</span>
          </div>
        </div>
      </div>` : "";

    const groups = {};
    (a.runs || []).forEach((run) => { (groups[run.display_name] = groups[run.display_name] || []).push(run); });
    const rows = Object.entries(groups).map(([name, runs]) => `<tr class="group-row"><td colspan="5">${esc(name)}${runs[0].library === "skyfield" ? ' <span class="note">· parses TLEs through python-sgp4; each version tested with the sgp4 of its time</span>' : ""}</td></tr>`
      + runs.map((run) => {
        if (run.status !== "ok") {
          return `<tr><td class="mono">${esc(run.version)}</td><td>${pill(run.status.replace("_", " "), "neutral")}</td><td colspan="3" class="note">${esc(run.error || "")}</td></tr>`;
        }
        const r = run.result;
        const sgp4 = (run.paired && run.paired.sgp4) || (run.library !== "sgp4" && run.versions && run.versions.sgp4);
        return `<tr><td class="mono">${esc(run.version)}${sgp4 ? ` <span class="note">(sgp4 ${esc(sgp4)})</span>` : ""}</td>
          <td>${pill(...(VERDICT[r.verdict] || [r.verdict, "neutral"]))}</td>
          <td>${checkPill(r.alpha5)}${r.alpha5 !== "pass" && r.alpha5_satnum_seen !== null && r.alpha5_satnum_seen !== undefined ? `<div class="note">reported ID: ${esc(JSON.stringify(r.alpha5_satnum_seen))}</div>` : ""}</td>
          <td>${checkPill(r.omm)}</td><td>${esc(r.summary)}</td></tr>`;
      }).join("")).join("");

    el.innerHTML = `${callout}
      <div class="card">
        <h3 class="h3">Version matrix</h3>
        ${rows ? `<div class="table-wrap"><table><thead><tr><th>Version</th><th>Verdict</th><th>Alpha-5 TLE</th><th>OMM JSON</th><th>What it means</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : '<p class="note">No automated runs in this audit.</p>'}
        <p class="stale-line"><b>${warn} of ${ok.length}</b> tested versions warn about 30-day-old orbit data. ${warn === 0 ? "None of them tell you the prediction may be kilometres off." : ""}</p>
        <p class="note">“Raw ID” means the orbit is right but the catalog number stays as text such as “A0000”, so lookups by number fail${raw.length ? ` (all ${raw.length} satellite.js versions)` : ""}. “Wrong ID” means it loaded without any error but reported a different satellite number. “Partly” means it can read the satellite from OMM but not from an Alpha-5 TLE.
          Test object: ${esc(target.name)} #${esc(target.catalog_number)}, data from ${esc(utc(target.epoch))}; control ${esc((a.control || {}).name)} #${esc((a.control || {}).catalog_number)}. Run on Python ${esc((a.environment || {}).python)}${(a.environment || {}).node ? `, Node ${esc(a.environment.node)}` : ""}.</p>
      </div>`;
    renderManual(a.manual || []);
    runChecker();
  }

  function firstInvalidInput(form) {
    let first = null;
    $$("input", form).forEach((input) => {
      if (input.type !== "url" && input.required && input.value.trim() === "") input.value = "";
      const valid = input.checkValidity();
      input.setAttribute("aria-invalid", String(!valid));
      if (!valid && !first) first = input;
    });
    return first;
  }
  const fieldName = (input) => (input.closest("label").firstChild.textContent || input.name).trim();

  function renderManual(entries) {
    const el = $("#manual-body");
    const table = entries.length ? `<div class="table-wrap"><table><thead><tr><th>Tool</th><th>Version</th><th>Verdict</th>
      <th>Alpha-5</th><th>OMM</th><th>Stale warning</th><th>Evidence</th>${CAN_ACT ? "<th></th>" : ""}</tr></thead><tbody>
      ${entries.map((m) => `<tr><td>${esc(m.tool)}</td><td class="mono">${esc(m.version)}</td><td>${pill(...(VERDICT[m.verdict] || [m.verdict, "neutral"]))}</td>
        <td>${checkPill(m.alpha5)}</td><td>${checkPill(m.omm)}</td>
        <td>${m.stale_warning === null ? pill("unknown", "neutral") : m.stale_warning ? pill("warns", "good") : pill("silent", "partial")}</td>
        <td>${m.evidence_url ? link(m.evidence_url, "link") : "—"}${m.notes ? `<div class="note">${esc(m.notes)}</div>` : ""}</td>
        ${CAN_ACT ? `<td><button class="btn btn--small" data-del-tool="${esc(m.tool)}" data-del-version="${esc(m.version)}">Remove</button></td>` : ""}</tr>`).join("")}
      </tbody></table></div>` : '<p class="note">No hand-tested tools recorded yet. Desktop apps such as Gpredict can\'t be probed automatically: import the TLE above and record what happens.</p>';
    const options = Object.keys(CHECK).map((k) => `<option value="${k}">${esc(CHECK[k][0])}</option>`).join("");
    el.innerHTML = `<section class="block"><div class="block__head"><p class="eyebrow">By hand</p><h2 class="h2">Hand-tested tools</h2></div><div class="card">${table}
      ${CAN_ACT ? `<form class="manual-form" id="manual-form" novalidate>
        <label>Tool<input class="input" name="tool" required maxlength="80" placeholder="Gpredict"></label>
        <label>Version<input class="input" name="version" required maxlength="40" placeholder="2.7"></label>
        <label>Alpha-5 TLE<select name="alpha5" class="select">${options}</select></label>
        <label>OMM<select name="omm" class="select">${options.replace('value="not_tested"', 'value="not_tested" selected')}</select></label>
        <label>Stale warning<select name="stale_warning" class="select"><option value="">unknown</option><option value="true">warns</option><option value="false">silent</option></select></label>
        <label class="wide">Evidence URL<input class="input" name="evidence_url" type="url" placeholder="https://…"></label>
        <label>Notes<input class="input" name="notes" maxlength="500"></label>
        <div class="field--submit" style="display:grid"><button class="btn" type="submit">Record result</button></div>
        <span class="form-error" id="manual-error" role="alert"></span>
      </form>` : ""}</div></section>`;
    if (!CAN_ACT) return;
    $("#manual-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target, errorEl = $("#manual-error");
      errorEl.textContent = "";
      const invalid = firstInvalidInput(form);
      if (invalid) { errorEl.textContent = `Check “${fieldName(invalid)}”: ${invalid.validationMessage}`; invalid.focus(); return; }
      const data = Object.fromEntries(new FormData(form));
      data.tool = data.tool.trim(); data.version = data.version.trim();
      data.stale_warning = data.stale_warning === "" ? null : data.stale_warning === "true";
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      try {
        await api("/api/manual", { method: "POST", body: JSON.stringify(data) });
        renderManual(await api("/api/manual"));
      } catch (err) { errorEl.textContent = err.message; button.disabled = false; }
    });
    $$("[data-del-tool]", el).forEach((btn) => btn.addEventListener("click", async () => {
      try {
        await api(`/api/manual?tool=${encodeURIComponent(btn.dataset.delTool)}&version=${encodeURIComponent(btn.dataset.delVersion)}`, { method: "DELETE" });
        renderManual(await api("/api/manual"));
      } catch (err) { $("#manual-error").textContent = err.message; }
    }));
  }

  // ---------- "Is your project blind?" ----------
  const SAMPLES = {
    python: "numpy>=1.26\nsgp4==2.12\nskyfield>=1.45\nrequests",
    node: '{\n  "name": "my-tracker",\n  "dependencies": {\n    "satellite.js": "^4.1.3",\n    "leaflet": "^1.9.4"\n  }\n}',
  };
  function parseDeps(text) {
    const deps = [];
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) {
      try {
        const json = JSON.parse(trimmed);
        ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].forEach((key) => {
          Object.entries(json[key] || {}).forEach(([name, spec]) => deps.push({ name: name.toLowerCase(), spec: String(spec), eco: "npm" }));
        });
        return deps;
      } catch (_) { /* not JSON: fall through to line parsing */ }
    }
    trimmed.split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.replace(/#.*$/, "").trim();
      if (!line) return;
      const poetry = line.match(/^["']?([A-Za-z0-9_.-]+)["']?\s*=\s*["']([^"']+)["']/);
      if (poetry) { deps.push({ name: poetry[1].toLowerCase(), spec: poetry[2], eco: "pypi" }); return; }
      const req = line.replace(/^["']|["'],?$/g, "").match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*((?:[<>=!~]=?|===)\s*[^;\s,]+(?:\s*,\s*(?:[<>=!~]=?|===)\s*[^;\s,]+)*)?/);
      if (req) deps.push({ name: req[1].toLowerCase(), spec: (req[2] || "").replace(/\s+/g, ""), eco: "pypi" });
    });
    return deps;
  }
  // Python spec -> {lo, loInc, hi, hiInc, exact}
  function pyBounds(spec) {
    const b = { lo: null, hi: null, exact: null, hiInc: false };
    if (!spec) return b;
    spec.split(",").forEach((clause) => {
      const m = clause.match(/^(===|==|>=|<=|~=|!=|>|<)(.+)$/);
      if (!m) return;
      const [, op, v] = m;
      if (op === "==" || op === "===") { if (!v.includes("*")) b.exact = v; else { b.lo = v.replace(/\.\*$/, ""); b.hi = bumpPrefix(v.replace(/\.\*$/, "")); } }
      else if (op === ">=" || op === ">") b.lo = v;
      else if (op === "<") b.hi = v;
      else if (op === "<=") { b.hi = v; b.hiInc = true; }
      else if (op === "~=") { b.lo = v; const parts = v.split("."); b.hi = bumpPrefix(parts.slice(0, Math.max(parts.length - 1, 1)).join(".")); }
    });
    return b;
  }
  function bumpPrefix(v) { const p = v.split(".").map(Number); p[p.length - 1] += 1; return p.join("."); }
  // npm range -> exclusive upper bound, or null if open-ended (a port of pinscan.max_allowed)
  function npmMax(spec) {
    const t = spec.trim().replace(/^[v=]+/, "");
    if (!t || t === "*" || t === "latest" || t === "x" || /[<>|]|\s-\s/.test(t)) return null;
    const parts = (s) => { const n = (s.match(/\d+/g) || []).slice(0, 3).map(Number); while (n.length < 3) n.push(0); return n; };
    if (t[0] === "^") { const [a, b, c] = parts(t.slice(1)); return a > 0 ? `${a + 1}.0.0` : b > 0 ? `0.${b + 1}.0` : `0.0.${c + 1}`; }
    if (t[0] === "~") { const [a, b] = parts(t.slice(1)); return `${a}.${b + 1}.0`; }
    const pieces = t.split(".");
    if (pieces.some((p) => /^[xX*]$/.test(p))) {
      const fixed = pieces.filter((p) => /^\d+$/.test(p)).map(Number);
      if (!fixed.length) return null;
      fixed[fixed.length - 1] += 1;
      return fixed.join(".");
    }
    if (/^\d+(\.\d+){0,2}/.test(t)) { const [a, b, c] = parts(t); return `${a}.${b}.${c + 1}`; }
    return null;
  }

  function auditThresholds() {
    const ok = (AUDIT && AUDIT.runs || []).filter((r) => r.status === "ok");
    const first = (lib, check) => ok.filter((r) => r.library === lib && r.result[check] === "pass").map((r) => r.version).sort(cmpVersion)[0];
    return { sgp4: first("sgp4", "alpha5") || "2.14", satjsOmm: first("satellite.js", "omm") || "6.0.0", runs: ok };
  }
  function assessDep(dep, th) {
    const tested = (lib, v) => th.runs.find((r) => r.library === lib && r.version === v);
    if (dep.eco === "pypi" && dep.name === "sgp4") {
      const b = pyBounds(dep.spec);
      if (b.exact) {
        const run = tested("sgp4", b.exact);
        if (run) {
          if (run.result.alpha5 === "pass") return ["good", `sgp4 ${b.exact}`, "Tested: reads six-digit satellites from Alpha-5 TLEs correctly."];
          return ["bad", `sgp4 ${b.exact}`, `Tested: ${run.result.summary}. Reported satellite ${JSON.stringify(run.result.alpha5_satnum_seen)} for #${(AUDIT.target || {}).catalog_number}. Upgrade to ${th.sgp4} or later.`];
        }
        return cmpVersion(b.exact, th.sgp4) < 0
          ? ["bad", `sgp4 ${b.exact}`, `Older than ${th.sgp4}, the first version we found that decodes Alpha-5. Expect six-digit satellites to be misread. Upgrade.`]
          : ["good", `sgp4 ${b.exact}`, `At or after ${th.sgp4}; we didn't test this exact version, but every version we tested from ${th.sgp4} on passes.`];
      }
      if (b.hi && (cmpVersion(b.hi, th.sgp4) < 0 || (cmpVersion(b.hi, th.sgp4) === 0 && !b.hiInc))) return ["bad", `sgp4 ${dep.spec}`, `Every version this allows is older than ${th.sgp4}: six-digit satellites will be misread. Raise the limit.`];
      if (b.lo && cmpVersion(b.lo, th.sgp4) >= 0) return ["good", `sgp4 ${dep.spec}`, `Only allows ${th.sgp4} or later.`];
      return ["partial", `sgp4 ${dep.spec || "(no version)"}`, `Allows versions before ${th.sgp4}. Fine if your environment or lock file resolves to ${th.sgp4}+; pin sgp4>=${th.sgp4} to be sure.`];
    }
    if (dep.eco === "pypi" && dep.name === "skyfield") {
      return ["info", `skyfield ${dep.spec || ""}`.trim(), `Skyfield reads TLEs through python-sgp4, so what matters is your sgp4 version (${th.sgp4}+ is fine). Load six-digit satellites from OMM where you can.`];
    }
    if (dep.eco === "npm" && dep.name === "satellite.js") {
      const hi = npmMax(dep.spec);
      if (hi && cmpVersion(hi, th.satjsOmm) <= 0) return ["bad", `satellite.js ${dep.spec}`, `Every version this allows is older than ${th.satjsOmm}: no OMM support, so six-digit satellites load only from Alpha-5 TLEs and their number stays as text (“A0000”).`];
      return ["partial", `satellite.js ${dep.spec}`, `OMM works from ${th.satjsOmm}. Alpha-5 TLEs still give the catalog number as text (“A0000”) in every version we tested: load OMM, or convert IDs with alpha5ToNumber (7.x).`];
    }
    return null;
  }
  function runChecker() {
    const out = $("#checker-out");
    const text = $("#checker-input").value;
    if (!text.trim()) { out.innerHTML = ""; return; }
    const deps = parseDeps(text);
    const th = auditThresholds();
    const results = deps.map((d) => assessDep(d, th)).filter(Boolean);
    if (!results.length) {
      out.innerHTML = `<p class="note">None of the audited libraries (python-sgp4, Skyfield, satellite.js) found in ${deps.length} dependenc${deps.length === 1 ? "y" : "ies"}. For other parsers such as PyEphem or tle.js, see ${link(SOURCES.gpconf, "gpconf's findings")}.</p>`;
      return;
    }
    const icon = { bad: ["Blind", "bad"], partial: ["Check", "partial"], good: ["OK", "good"], info: ["Note", "info"] };
    out.innerHTML = `<ul class="verdict-list">${results.map(([kind, what, why]) => `<li class="verdict-item">${pill(...icon[kind])}<div><span class="mono">${esc(what)}</span><p>${esc(why)}</p></div></li>`).join("")}</ul>`;
  }

  // =====================================================================
  // 4. Fixed yet?
  // =====================================================================
  const STATUS_LABEL = {
    fixed_before_headline: ["Ready before the headline", "good"], fixed_after_headline: ["Fixed after the headline", "info"],
    fixed: ["Fixed", "good"], partial: ["Partly fixed", "partial"], fix_pending: ["Fix waiting", "partial"],
    fix_merged: ["Fix merged, not released", "partial"], fix_released: ["Fix released, not yet tested", "info"],
    not_started: ["Not started", "bad"], unknown: ["Not audited", "neutral"],
  };

  function renderUnsolved(scorecard, audit, pinscan, census) {
    const ok = ((audit && audit.runs) || []).filter((r) => r.status === "ok");
    const silent = ok.filter((r) => r.result.silent_failure);
    const raw = ok.filter((r) => r.result.alpha5 === "raw_id");
    const warn = ok.filter((r) => r.result.stale_warning).length;
    const libs = (scorecard && scorecard.libraries) || [];
    const gpredict = libs.find((l) => l.library === "gpredict");
    const sgpPins = pinscan && pinscan.targets.find((t) => t.library === "sgp4");
    const items = [];
    if (silent.length) {
      items.push(["bad", silent.length === 1 ? "1 version" : `${silent.length} versions`, "Silent wrong answers, still installable",
        `${esc(list(silent.map((r) => `${r.display_name} ${r.version}`)))} report six-digit satellites as #${esc(JSON.stringify(silent[0].result.alpha5_satnum_seen))} with no error. PyPI still serves them.
         ${sgpPins ? `<strong>${num(sgpPins.repositories_pinned_below)} public projects</strong> pin python-sgp4 before ${esc(sgpPins.first_good_version)}.` : (LIVE ? "How many projects pin them? Run the pin scan (needs GITHUB_TOKEN)." : "")}`]);
    }
    if (raw.length) {
      items.push(["partial", `${raw.length} of ${raw.length}`, "satellite.js still returns “A0000”",
        `Every satellite.js version we tested (${esc(raw.map((r) => r.version).join(", "))}) hands back the catalog number as the text “A0000”. Code that looks satellites up by number misses them unless it calls the new helper.`]);
    }
    if (ok.length) {
      items.push(["partial", `${warn} of ${ok.length}`, "No warning about stale data",
        `None of the tested versions tell you the orbit data is 30 days old, when predictions can be tens of kilometres off. <a href="#dish">See what that does to an antenna →</a>`]);
    }
    if (gpredict && (gpredict.status === "fix_merged" || gpredict.status === "fix_pending" || gpredict.status === "not_started")) {
      items.push(["bad", gpredict.status === "fix_merged" ? "Merged, unreleased" : STATUS_LABEL[gpredict.status][0], "Desktop trackers lag behind",
        gpredict.fix_pr ? `Gpredict, used by many radio amateurs, merged its fix (${link(gpredict.fix_pr.url, `PR #${gpredict.fix_pr.number}`)}) on ${esc(niceDate(gpredict.fix_pr.merged_at))}, but ${gpredict.fix_released_in ? `only release ${esc(gpredict.fix_released_in)} has it` : "no release includes it yet"}. We haven't hand-tested it.`
          : "Gpredict has no merged fix we could find."]);
    }
    items.push(["bad", census ? num(census.blind_in_orbit) : "All", "CelesTrak's TLE files leave them out",
      `CelesTrak publishes six-digit objects only as ${term("omm")} (JSON, XML, CSV, KVN), never as TLE (${link(SOURCES.celestrakFormats, "their docs")}). Software that reads only those TLE files sees none of them, however up to date its parser is.`]);
    $("#unsolved-body").innerHTML = `<div class="unsolved">${items.map(([kind, stat, title, text]) => `
      <article class="card unsolved__item${kind === "partial" ? " unsolved__item--partial" : ""}">
        <div class="unsolved__stat">${stat}</div><h3>${esc(title)}</h3><p>${text}</p></article>`).join("")}</div>`;
  }

  function renderPinscan(pinscan) {
    if (!pinscan) return "";
    return `<section class="block"><div class="block__head"><p class="eyebrow">In the wild</p><h2 class="h2">Projects still pinned to old versions</h2>
      <p class="panel__lede">${esc(pinscan.method)} Scanned ${esc(niceDate(pinscan.generated_at))}.</p></div>
      <div class="grid-2">${pinscan.targets.map((t) => `<article class="card"><h3 class="h3">${esc(t.display_name)} before ${esc(t.first_good_version)}</h3>
        <div class="fact__n">${num(t.repositories_pinned_below)}</div>
        <p class="note">public repositories, in ${num(t.files_scanned)} of about ${num(t.files_reported_by_github)} matching files. ${esc(t.consequence)}.</p>
        ${t.examples.length ? `<ul class="related">${t.examples.slice(0, 6).map((ex) => `<li>${link(ex.url, ex.repo)} <span class="mono note">${esc(ex.pinned)}</span></li>`).join("")}</ul>` : ""}
      </article>`).join("")}</div></section>`;
  }

  function renderScorecard(s, pinscan) {
    dataChip($("#chip-fixed"), { label: "Releases and GitHub checked", iso: s.generated_at });
    const counts = Object.entries(s.counts || {}).map(([k, v]) => `<strong>${v}</strong> ${esc((STATUS_LABEL[k] || [k])[0].toLowerCase())}`).join(" · ");
    $("#scorecard-body").innerHTML = `${renderPinscan(pinscan)}
      <section class="block"><div class="block__head"><p class="eyebrow">Library by library</p><h2 class="h2">The scorecard</h2>
      <p class="score-summary">${num(daysSinceHeadline())} days after the headline: ${counts}</p></div>
      <div class="score-grid">${(s.libraries || []).map((lib) => {
        const [label, kind] = STATUS_LABEL[lib.status] || [lib.status, "neutral"];
        const reach = lib.reach || {};
        const related = (lib.related_work || []).slice(0, 5);
        const latestOk = lib.latest_tested_verdict === "sees";
        const latest = lib.latest_release ? `<div class="latest"><span>Latest release <span class="mono">${esc(lib.latest_release)}</span>${lib.latest_release_date ? ` · ${esc(niceDate(lib.latest_release_date))}` : ""}</span>
          ${lib.latest_tested_version ? (latestOk ? pill("newest tested: sees it", "good") : pill(`newest tested: ${(VERDICT[lib.latest_tested_verdict] || [lib.latest_tested_verdict])[0].toLowerCase()}`, "partial")) : pill("not tested", "neutral")}</div>` : "";
        const errors = (lib.errors || []).map((e) => (typeof e === "string" ? { message: e, detail: e } : e));
        return `<article class="card score-card"><h3>${esc(lib.display_name)} ${pill(label, kind)}</h3>
          <p class="note" style="margin:0">${esc(lib.notes)}</p>
          ${latest}
          <dl class="kv">
            ${lib.first_passing_tested_version ? `<dt>Sees six-digit objects since</dt><dd>${esc(lib.first_passing_tested_version)} (tested) · ${esc(niceDate(lib.first_passing_release_date))}</dd>` : ""}
            ${lib.first_omm_tested_version && lib.status === "partial" ? `<dt>Reads OMM since</dt><dd>${esc(lib.first_omm_tested_version)} · ${esc(niceDate(lib.first_omm_release_date))}</dd>` : ""}
            ${lib.silent_failure_versions && lib.silent_failure_versions.length ? `<dt>Silent failures in</dt><dd>${esc(lib.silent_failure_versions.join(", "))}</dd>` : ""}
            ${lib.raw_id_versions && lib.raw_id_versions.length ? `<dt>Raw “A0000” IDs in</dt><dd>${esc(lib.raw_id_versions.join(", "))}</dd>` : ""}
            ${lib.inherits ? `<dt>Parses TLEs with</dt><dd>${esc(lib.inherits)}${Object.keys(lib.paired_versions || {}).length ? ` (${esc(Object.entries(lib.paired_versions).map(([v, p]) => `${v} → sgp4 ${p.sgp4}`).join(", "))})` : ""}</dd>` : ""}
            ${lib.fix_pr ? `<dt>Fix merged</dt><dd>${link(lib.fix_pr.url, `#${lib.fix_pr.number}`)} · ${esc(niceDate(lib.fix_pr.merged_at))}</dd>
              <dt>First release with it</dt><dd>${lib.fix_released_in ? `${esc(lib.fix_released_in)} · ${esc(niceDate(lib.fix_release_date))}` : "none yet"}</dd>` : ""}
            <dt>Versions tested</dt><dd>${esc((lib.tested_versions || []).join(", ") || "none")}</dd>
            <dt>Downloads last week</dt><dd>${reach.downloads_last_week !== undefined && reach.downloads_last_week !== null ? num(reach.downloads_last_week) : `<span title="${esc(reach.downloads_error || "No download statistics for this tool")}">unavailable</span>`}</dd>
            <dt>GitHub stars</dt><dd>${reach.stars !== undefined && reach.stars !== null ? num(reach.stars) : `<span title="${esc(reach.github_error || "")}">unavailable</span>`}</dd>
          </dl>
          <div><strong class="note">Related issues and pull requests</strong>
            ${related.length ? `<ul class="related">${related.map((r) => `<li>${pill(r.state, r.state === "merged" ? "good" : r.state === "open" ? "partial" : "neutral")}
              ${link(r.url, `${r.kind.toUpperCase()} #${r.number}`)} ${esc(r.title)}${r.match === "possible" ? ' <span class="possible">possibly related (mentions OMM)</span>' : ""}</li>`).join("")}</ul>`
              : '<p class="note">None found about catalog numbers or Alpha-5.</p>'}
          </div>
          ${errors.map((e) => `<p class="warn-text" title="${esc(e.detail || "")}">⚠ ${esc(e.message)}</p>`).join("")}
          <p class="note" style="margin:0">${link(`https://github.com/${lib.repo}`, lib.repo)}</p>
        </article>`;
      }).join("")}</div>
      <p class="note">“Sees since” is the earliest <em>tested</em> version that passed. Matches that only mention OMM are shown as possibly related and don't count as work on the fix.</p></section>`;
  }

  const OTHERS = [
    { name: "gpconf", sub: "Independent test kit, 2026", href: SOURCES.gpconf, featured: true,
      covers: "A conformance corpus for parsers (21 cases: Alpha-5, six- and nine-digit IDs, OMM in four formats), a live tracker, and findings reported to eight libraries. Its site listed 38 findings, 24 fixed, on 12 Dec 2026.",
      open: "It tests each parser in depth at one pinned version. It doesn't count the affected objects, follow every released version over time, look at which versions projects actually pin, or show what stale data does to an antenna. If you maintain a parser, use gpconf; Blindspot is for the people downstream." },
    { name: "Gpredict PR #446", sub: "Desktop tracker", href: SOURCES.gpredict446,
      covers: "Alpha-5 parsing in a desktop app many radio amateurs use. Merged 14 Nov 2026.", open: "Not in a release when we checked, so installed copies still can't read six-digit TLEs." },
    { name: "satellite.js PR #187", sub: "JavaScript SGP4", href: SOURCES.satjs187,
      covers: "An alpha5ToNumber helper, shipped in 7.x.", open: "The catalog number is still returned as text by default; every app has to know to call the helper." },
    { name: "python-sgp4 #170, #180", sub: "Python SGP4", href: "https://github.com/brandon-rhodes/python-sgp4/pulls",
      covers: "Open pull requests on catalog-number handling in OMM, beyond the Alpha-5 support added in 2.14.", open: "Old versions (2.12, 2.13) that misread silently are still installable, and there's no stale-data warning." },
    { name: "SatNOGS DB", sub: "Volunteer network database", href: SOURCES.satnogsDb,
      covers: "Moved to OMM on 18 Nov 2026 and serves placeholder TLEs for tools without Alpha-5.", open: "A placeholder number isn't the catalog number, so tools and people can disagree about which satellite they mean." },
    { name: "alpha5 (npm)", sub: "Helper package, May 2026", href: "https://www.npmjs.com/package/alpha5",
      covers: "Encode and decode Alpha-5 designators in JavaScript.", open: "Only helps code that adopts it." },
    { name: "CelesTrak", sub: "Data provider", href: SOURCES.celestrakFormats,
      covers: "Publishes every object in OMM formats and documents that TLE can't carry six-digit numbers.", open: "Software still has to switch formats; nothing tells you that a tool is silently missing objects." },
    { name: "Commercial trackers", sub: "Not examined", href: "",
      covers: "We didn't search for or test commercial software.", open: "We can't say whether it is affected." },
  ];
  function renderOthers() {
    $("#others").innerHTML = OTHERS.map((o) => `<div class="other${o.featured ? " other--featured" : ""}">
        <div class="other__name">${o.href ? link(o.href, o.name) : esc(o.name)}<span class="note">${esc(o.sub)}</span></div>
        <div class="other__col"><h4>What it covers</h4><p>${esc(o.covers)}</p></div>
        <div class="other__col"><h4>What it leaves open</h4><p>${esc(o.open)}</p></div>
      </div>`).join("")
      + `<p class="note">Searches we ran: each library's GitHub issues and pull requests for “alpha5”, “six-digit” and “OMM”; npm for “alpha5”; the Libre Space and AMSAT forums; and web searches for “catalog number 100000 TLE” and “six-digit NORAD TLE parser”.</p>`;
  }

  async function loadFixed({ fresh = false } = {}) {
    const el = $("#scorecard-body");
    skeleton(el, "cards");
    skeleton($("#unsolved-body"), "rows");
    const [audit, pinscan, census] = await Promise.all([tryData("audit"), tryData("pinscan"), tryData("census")]);
    if (fresh) { dataCache.delete("scorecard"); dataCache.delete("pinscan"); }
    let scorecard = null;
    try {
      scorecard = await getData("scorecard", { fresh });
    } catch (err) {
      if (err.status === 404) {
        if (LIVE) empty(el, "No scorecard yet", "Re-check releases and GitHub to build it.", "python -m blindspot scorecard");
        else empty(el, "Not included in this snapshot", "This report was exported before the scorecard existed.");
      } else failure(el, err.message, () => loadFixed({ fresh: true }));
    }
    const pins = fresh ? await tryData("pinscan") : pinscan;
    renderUnsolved(scorecard, audit, pins, census);
    if (scorecard) renderScorecard(scorecard, pins);
  }

  // =====================================================================
  // 5. Will my dish miss? — sky plot with a data-age slider
  // =====================================================================
  const STATIONS = [
    { id: 2550, name: "USU GAS · Utah, USA", lat: 41.7, lon: -111.8, alt: 1382 },
    { id: 1696, name: "PE0SAT-31 · Netherlands", lat: 51.7, lon: 5.0, alt: 5 },
    { id: 2107, name: "JH4XSY · Japan", lat: 36.1, lon: 140.2, alt: 5 },
    { id: 1861, name: "LW2DYB · Argentina", lat: -38.3, lon: -57.9, alt: 10 },
  ];
  const VERDICT_TEXT = {
    on_target: "On target: the data is fresh enough for this antenna",
    marginal: "Marginal: the worst-case error eats most of the beam",
    likely_miss: "Likely miss: the worst-case error is wider than the beam",
    not_applicable: "No verdict: the error model doesn't apply to this orbit",
  };
  const pointingVerdict = (errDeg, beam) => (errDeg <= beam / 4 ? "on_target" : errDeg <= beam / 2 ? "marginal" : "likely_miss");

  const Dish = (() => {
    const SIZE = 400, C = 200, R = 168;
    let autoRan = false;
    let anim = 0;
    const polar = (alt, az) => {
      const r = R * (90 - Math.max(alt, -4)) / 90;
      return [C + r * Math.sin(az * DEG), C - r * Math.cos(az * DEG)];
    };
    function at(track, t) {
      if (t <= track[0].t) return track[0];
      for (let i = 1; i < track.length; i += 1) {
        if (track[i].t >= t) {
          const a = track[i - 1], b = track[i], k = (t - a.t) / (b.t - a.t);
          let daz = b.az - a.az;
          if (daz > 180) daz -= 360; if (daz < -180) daz += 360;
          return { t, alt: a.alt + (b.alt - a.alt) * k, az: (a.az + daz * k + 360) % 360, range_km: a.range_km + (b.range_km - a.range_km) * k };
        }
      }
      return track[track.length - 1];
    }
    const pathFor = (pts) => {
      let d = "", pen = false;
      pts.forEach((p) => {
        if (p.alt < 0) { pen = false; return; }
        const [x, y] = polar(p.alt, p.az);
        d += `${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
        pen = true;
      });
      return d;
    };

    function plotSvg() {
      const rings = [0, 30, 60].map((alt) => {
        const r = R * (90 - alt) / 90;
        return `<circle class="ring${alt === 0 ? " ring--horizon" : ""}" cx="${C}" cy="${C}" r="${r}"/>
          <text class="lbl" x="${C + 4}" y="${C - r + 13}">${alt}°</text>`;
      }).join("");
      const card = [["N", 0], ["E", 90], ["S", 180], ["W", 270]].map(([t, az]) => {
        const [x, y] = polar(-9, az);
        return `<text class="cardinal" x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle">${t}</text>`;
      }).join("");
      return `<svg class="skyplot" viewBox="0 0 ${SIZE} ${SIZE}" role="img" aria-labelledby="skyplot-title">
        <title id="skyplot-title">Sky above the station: the satellite's real path, and where stale data would point the antenna</title>
        <line class="axis" x1="${C}" y1="${C - R}" x2="${C}" y2="${C + R}"/><line class="axis" x1="${C - R}" y1="${C}" x2="${C + R}" y2="${C}"/>
        ${rings}${card}
        <text class="lbl" x="${C + 4}" y="${C - 4}">90° (overhead)</text>
        <path class="track-true" id="plot-true" data-tip="Where the satellite really goes, from current orbit data"/>
        <path class="track-stale" id="plot-stale" data-tip="Where orbit data this old says it is: the same path, but early or late"/>
        <circle class="beam" id="plot-beam" r="0" data-tip="The antenna's beam (half the beamwidth), centred where the old data points it"/>
        <circle class="err" id="plot-err" r="0" data-tip="Worst-case pointing error for data this old"/>
        <circle class="dish-dot" id="plot-dish" r="5" data-tip="Where the antenna points, following the old data"/>
        <circle class="sat-true" id="plot-sat" r="5.5" data-tip="Where the satellite really is"/>
      </svg>`;
    }

    function render(p, { sample = false } = {}) {
      const el = $("#pass-body");
      if (!p.found) {
        const titles = { always_visible: "Always above the horizon", below_horizon: "No pass in this window" };
        empty(el, titles[p.reason] || `No pass found for ${p.satellite.name || p.satellite.catalog_number}`,
          `${p.message}${p.model_message ? ` ${p.model_message}` : ""}`);
        return;
      }
      const pass = p.pass;
      const beam = p.station.beamwidth_deg;
      const tc = (Date.parse(pass.culminate) - Date.parse(pass.rise)) / 1000;
      const model = p.error_model;
      const valid = p.model_valid !== false && model;
      const actualAge = clamp(p.data_age_days, 0, 30);
      el.innerHTML = `${sample ? `<p class="note">Pre-computed when this report was exported: #${esc(p.satellite.catalog_number)} over ${esc(STATIONS[0].name)}. The form needs the live server.</p>` : ""}
        <div class="dish">
          <div class="card">${plotSvg()}
            <div class="plot-legend"><span><i></i>Real path</span><span><i class="stale"></i>Old data's path</span><span><i class="beam"></i>Beam</span><span><i class="err"></i>Error</span></div>
            <div class="detail__actions" style="margin-top:12px"><button class="btn btn--small" type="button" id="plot-play">▶ Play the pass</button>
              <span class="note">${pass.in_progress ? "Pass in progress now. " : ""}Hover the shapes for what they mean.</span></div>
          </div>
          <div class="dish__side">
            <div class="card">
              <p class="verdict" id="dish-verdict"></p>
              <p class="note" style="margin:6px 0 0">${esc(p.satellite.name)} (#${esc(p.satellite.catalog_number)}) · orbit data from ${esc(utc(p.satellite.epoch))}
                ${p.stale ? pill("stale data", "bad") : pill("fresh data", "good")}</p>
            </div>
            ${valid ? `<div class="slider">
              <div class="slider__top"><label for="age-slider">If the orbit data were this old at the pass</label><span class="slider__value" id="age-value"></span></div>
              <input type="range" id="age-slider" min="0" max="30" step="0.5" value="${actualAge}" aria-describedby="age-help">
              <div class="slider__scale"><span>0 days</span><span>actual: ${num(p.data_age_days, 1)} d</span><span>30 days</span></div>
              <p class="note" id="age-help" style="margin:0">Drag it: the dashed path drifts, the error circle grows, and the verdict changes.</p>
            </div>` : `<div class="card"><p style="margin:0">${esc(p.model_message || "The error model doesn't apply to this orbit.")}</p></div>`}
            <div class="card"><dl class="kv">
              <dt>Rise · highest · set (UTC)</dt><dd>${esc(pass.rise.slice(11, 19))} · ${esc(pass.culminate.slice(11, 19))} · ${esc(pass.set.slice(11, 19))}</dd>
              <dt>Date</dt><dd>${esc(pass.culminate.slice(0, 10))}</dd>
              <dt>Highest elevation · azimuth</dt><dd>${num(pass.max_elevation_deg, 1)}° · ${num(pass.azimuth_at_max_deg, 1)}°</dd>
              <dt>Range at highest point</dt><dd>${num(pass.range_at_max_km)} km</dd>
              <dt>${term("beamwidth")}</dt><dd>${num(beam, 1)}°</dd>
              ${valid ? `<dt>Position error (worst)</dt><dd id="out-km">—</dd><dt>Pointing error (worst)</dt><dd id="out-deg">—</dd><dt>Early or late by</dt><dd id="out-s">—</dd>` : ""}
            </dl>
            <p class="note" style="margin:12px 0 0">${esc(p.model_source)}${p.upcoming_passes > 1 ? ` ${p.upcoming_passes} passes in the search window.` : ""}</p></div>
          </div>
        </div>`;

      const track = p.track || [];
      $("#plot-true").setAttribute("d", pathFor(track));
      const setMarkers = (t, dt) => {
        const real = at(track, t), pointed = at(track, t - dt);
        const [sx, sy] = polar(real.alt, real.az), [dx, dy] = polar(pointed.alt, pointed.az);
        $("#plot-sat").setAttribute("cx", sx); $("#plot-sat").setAttribute("cy", sy);
        $("#plot-dish").setAttribute("cx", dx); $("#plot-dish").setAttribute("cy", dy);
        ["#plot-beam", "#plot-err"].forEach((id) => { $(id).setAttribute("cx", dx); $(id).setAttribute("cy", dy); });
      };
      let dtNow = 0;
      const update = () => {
        if (!valid) {
          const v = $("#dish-verdict"); v.className = "verdict verdict--not_applicable"; v.textContent = VERDICT_TEXT.not_applicable;
          $("#plot-stale").setAttribute("d", ""); setMarkers(tc, 0);
          $("#plot-beam").setAttribute("r", R * (beam / 2) / 90);
          return;
        }
        const age = Number($("#age-slider").value);
        const errKm = model.at_epoch_km + model.growth_km_per_day.high * age;
        const errDeg = Math.atan2(errKm, pass.range_at_max_km) / DEG;
        dtNow = errKm / pass.velocity_km_s;
        const verdict = pointingVerdict(errDeg, beam);
        $("#age-value").textContent = `${num(age, 1)} days`;
        $("#out-km").textContent = `${num(errKm, 1)} km`;
        $("#out-deg").textContent = `${num(errDeg, 2)}°`;
        $("#out-s").textContent = `${num(dtNow, 1)} s`;
        const v = $("#dish-verdict");
        v.className = `verdict verdict--${verdict}`;
        v.textContent = VERDICT_TEXT[verdict];
        $("#plot-stale").setAttribute("d", pathFor(track.map((pt) => at(track, pt.t - dtNow))));
        $("#plot-beam").setAttribute("r", (R * (beam / 2) / 90).toFixed(1));
        $("#plot-err").setAttribute("r", Math.max(2, R * errDeg / 90).toFixed(1));
        setMarkers(tc, dtNow);
      };
      if (valid) $("#age-slider").addEventListener("input", update);
      update();

      $("#plot-play").addEventListener("click", () => {
        cancelAnimationFrame(anim);
        const t0 = track[0].t, t1 = track[track.length - 1].t;
        if (REDUCED_MOTION) { setMarkers(tc, dtNow); return; }
        const start = performance.now(), duration = 6000;
        const step = (now) => {
          const k = clamp((now - start) / duration, 0, 1);
          setMarkers(t0 + (t1 - t0) * k, dtNow);
          if (k < 1) anim = requestAnimationFrame(step); else setMarkers(tc, dtNow);
        };
        anim = requestAnimationFrame(step);
      });
      bindPlotTips(el);
    }

    function bindPlotTips(root) {
      let tip = $(".plot-tip");
      if (!tip) { tip = document.createElement("div"); tip.className = "plot-tip"; tip.hidden = true; document.body.appendChild(tip); }
      $$("[data-tip]", root).forEach((node) => {
        node.addEventListener("mouseenter", () => { tip.textContent = node.dataset.tip; tip.hidden = false; });
        node.addEventListener("mousemove", (e) => { tip.style.left = `${Math.min(e.clientX + 12, window.innerWidth - 270)}px`; tip.style.top = `${e.clientY + 12}px`; });
        node.addEventListener("mouseleave", () => { tip.hidden = true; });
      });
    }

    async function submit() {
      const form = $("#pass-form"), errorEl = $("#pass-error");
      errorEl.textContent = "";
      const invalid = firstInvalidInput(form);
      if (invalid) { errorEl.textContent = `Check “${fieldName(invalid)}”: ${invalid.validationMessage}`; invalid.focus(); return; }
      const data = new FormData(form);
      const params = new URLSearchParams();
      ["catnr", "lat", "lon", "alt", "beam", "min_el", "hours"].forEach((k) => { if (data.get(k) !== "") params.set(k, data.get(k)); });
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      skeleton($("#pass-body"), "dish");
      try {
        render(await api(`/api/pass?${params}`));
      } catch (err) {
        if (err.status === 404) empty($("#pass-body"), "No orbit data for that satellite", err.message);
        else failure($("#pass-body"), err.message);
      } finally {
        button.disabled = false;
      }
    }

    function init() {
      const form = $("#pass-form");
      $("#station-presets").innerHTML = STATIONS.map((s, i) => `<span style="display:inline-flex;align-items:center;gap:4px">
        <button type="button" class="chip${i === 0 ? " is-active" : ""}" data-station="${i}">${esc(s.name)}</button>
        <a class="note" href="https://network.satnogs.org/stations/${s.id}/" target="_blank" rel="noopener" aria-label="SatNOGS page for ${esc(s.name)}">↗</a></span>`).join("");
      $$("[data-station]").forEach((btn) => btn.addEventListener("click", () => {
        const s = STATIONS[Number(btn.dataset.station)];
        form.lat.value = s.lat; form.lon.value = s.lon; form.alt.value = s.alt;
        $$("[data-station]").forEach((b) => b.classList.toggle("is-active", b === btn));
        if (LIVE) submit();
      }));
      if (!LIVE) {
        $$("input, button[type=submit]", form).forEach((n) => { n.disabled = true; });
        if (SNAPSHOT.sample_pass) render(SNAPSHOT.sample_pass, { sample: true });
        else empty($("#pass-body"), "Live feature", "The pointing check runs on the server: start it with python -m blindspot serve.");
        return;
      }
      form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
    }
    function onShow() { if (LIVE && !autoRan) { autoRan = true; submit(); } }
    function openFor(catnr) {
      showTab("dish");
      $("#pass-form").catnr.value = String(catnr);
      autoRan = true;
      if (LIVE) submit();
    }
    return { init, onShow, openFor };
  })();

  // =====================================================================
  // 6. What can't it do? — where the data came from
  // =====================================================================
  async function loadSources() {
    const [census, audit, scorecard, pinscan] = await Promise.all([tryData("census"), tryData("audit"), tryData("scorecard"), tryData("pinscan")]);
    const rows = [];
    Object.values((census && census.data_sources) || {}).forEach((s) => rows.push([s.label, s.fetched_at, s.stale ? "download failed; older copy in use" : ""]));
    if (audit) rows.push(["Library audit", audit.generated_at, ""]);
    if (scorecard) rows.push(["PyPI, npm and GitHub (scorecard)", scorecard.generated_at, ""]);
    rows.push(["GitHub pin scan", pinscan ? pinscan.generated_at : null, pinscan ? "" : "not run yet"]);
    if (!LIVE) rows.push(["This snapshot exported", SNAPSHOT.exported_at, ""]);
    $("#sources-body").innerHTML = `<div class="sources">${rows.map(([label, iso, note]) => `<div><span>${esc(label)}</span>
      <span class="note">${iso ? `${esc(utc(iso))} · ${esc(ageText(iso))} ago` : ""}${note ? ` ${esc(note)}` : ""}</span></div>`).join("")}</div>`;
  }

  // =====================================================================
  // Tabs, routing and boot
  // =====================================================================
  const TABS = ["problem", "scale", "software", "fixed", "dish", "limits"];
  const SECTIONS = {
    problem: loadProblem,
    scale: () => loadSection("census", $("#census-hero"), "counter", renderCensus,
      { title: "No catalog data yet", message: "Re-download the catalog to count the six-digit objects.", command: "python -m blindspot census" }),
    software: () => loadSection("audit", $("#audit-body"), "table", renderAudit,
      { title: "No audit yet", message: "Re-test the library versions to build the matrix.", command: "python -m blindspot audit" }),
    fixed: () => { renderOthers(); return loadFixed(); },
    dish: () => {},
    limits: loadSources,
  };

  function showTab(name, { focus = false, scroll = true } = {}) {
    if (!TABS.includes(name)) name = "problem";
    $$(".tab").forEach((tab) => {
      const on = tab.dataset.tab === name;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      if (on) {
        if (focus) tab.focus();
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
    $$(".panel").forEach((panel) => { panel.hidden = panel.id !== `panel-${name}`; });
    Sky.setActive(name === "scale");
    if (!loaded.has(name)) { loaded.add(name); Promise.resolve(SECTIONS[name]()).catch((err) => console.error(err)); }
    if (name === "dish") Dish.onShow();
    if (location.hash !== `#${name}`) history.replaceState(null, "", `#${name}`);
    if (scroll) window.scrollTo({ top: 0, behavior: "auto" });
  }

  function bindTabs() {
    const tabs = $$(".tab");
    tabs.forEach((tab) => tab.addEventListener("click", () => showTab(tab.dataset.tab)));
    $(".tabs").addEventListener("keydown", (e) => {
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      showTab(tabs[(next + tabs.length) % tabs.length].dataset.tab, { focus: true });
    });
    // Fade edges on the scrolling tab bar show there is more to see on small screens.
    const strip = $(".tabs"), wrap = $("#tabs-wrap");
    const fades = () => {
      wrap.style.setProperty("--fade-left", strip.scrollLeft > 4 ? "1" : "0");
      wrap.style.setProperty("--fade-right", strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 4 ? "1" : "0");
    };
    strip.addEventListener("scroll", fades, { passive: true });
    window.addEventListener("resize", fades);
    fades();
    window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));
  }

  async function boot() {
    drawStarfield();
    window.addEventListener("resize", drawStarfield);
    $$(".js-day").forEach((n) => { n.textContent = daysSinceHeadline(); });
    Terms.init();
    Overflow.init();
    Drawer.init();
    $("#try-input").addEventListener("input", renderTry);
    $$("[data-try]").forEach((b) => b.addEventListener("click", () => { $("#try-input").value = b.dataset.try; renderTry(); }));
    renderTry();
    $("#checker-run").addEventListener("click", runChecker);
    $("#checker-input").addEventListener("input", () => { if (!$("#checker-input").value.trim()) $("#checker-out").innerHTML = ""; });
    $$("[data-sample]").forEach((b) => b.addEventListener("click", () => { $("#checker-input").value = SAMPLES[b.dataset.sample]; runChecker(); }));

    if (LIVE) {
      STATUS = await api("/api/status").catch(() => null);
      CAN_ACT = !(STATUS && STATUS.read_only);
      $("#footer-mode").textContent = CAN_ACT ? "Live server." : "Read-only server.";
    } else {
      CAN_ACT = false;
      const banner = $("#mode-banner");
      banner.hidden = false;
      banner.textContent = `Offline snapshot exported ${utc(SNAPSHOT.exported_at)}. Everything here works without a server; only new pointing checks need one.`;
      $("#footer-mode").textContent = `Snapshot exported ${utc(SNAPSHOT.exported_at)}.`;
    }
    if (!CAN_ACT) $$(".live-only").forEach((n) => { n.hidden = true; });
    if (LIVE && STATUS && STATUS.read_only) {
      const banner = $("#mode-banner");
      banner.hidden = false;
      banner.textContent = "This server is read-only: downloads, re-tests and edits are switched off.";
    }

    if (CAN_ACT) {
      $("#refresh-census").addEventListener("click", (e) => runJob("/api/census/refresh", $("#job-census"), e.currentTarget, async () => {
        dataCache.delete("sky"); dataCache.delete("census");
        markHave("sky", "census");
        await SECTIONS.scale();
      }));
      $("#run-audit").addEventListener("click", (e) => {
        const input = $("#audit-target");
        const target = Number(input.value.trim());
        if (!/^\d{6}$/.test(input.value.trim()) || target < SIX || target > ALPHA5_MAX) {
          input.setAttribute("aria-invalid", "true");
          $("#job-audit").hidden = false;
          $("#job-audit").className = "job job--failed";
          $("#job-audit").textContent = "Test object must be a catalog number from 100000 to 339999.";
          input.focus();
          return;
        }
        input.setAttribute("aria-invalid", "false");
        runJob("/api/audit/run", $("#job-audit"), e.currentTarget, async () => {
          dataCache.delete("audit"); dataCache.delete("sky");
          markHave("audit");
          await SECTIONS.software();
        }, { target });
      });
      $("#refresh-scorecard").addEventListener("click", (e) => runJob("/api/scorecard/refresh", $("#job-scorecard"), e.currentTarget, () => { markHave("scorecard"); return loadFixed({ fresh: true }); }));
      $("#run-pinscan").addEventListener("click", (e) => {
        if (STATUS && !STATUS.github_token) {
          const job = $("#job-pinscan");
          job.hidden = false; job.className = "job job--failed";
          job.innerHTML = '<div class="job__title">Needs a GitHub token</div>GitHub only allows code search with a token. Set GITHUB_TOKEN (no scopes needed), restart the server and try again.';
          return;
        }
        runJob("/api/pinscan/run", $("#job-pinscan"), e.currentTarget, () => { markHave("pinscan"); loaded.delete("problem"); return loadFixed({ fresh: true }); });
      });
    }

    Dish.init();
    bindTabs();
    Sky.init();
    showTab(location.hash.slice(1) || "problem", { scroll: false });
  }

  boot();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", blindspotMain);
else blindspotMain();
