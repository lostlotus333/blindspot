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
  const SIX = 100000;
  const ALPHA5_MAX = 339999;
  let STATUS = null;          // /api/status in live mode
  let CAN_ACT = LIVE;         // false in snapshot mode and on a read-only server
  const dataCache = new Map();
  const DATA = { census: null, audit: null, scorecard: null, pinscan: null, manual: [] };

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
  const lerp = (a, b, t) => a + (b - a) * t;
  const pill = (label, kind, title) => `<span class="pill pill--${kind}"${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</span>`;
  const st = (kind, html) => `<span class="st st--${kind}">${html}</span>`;
  const utc = (iso) => (iso ? `${String(iso).replace("T", " ").slice(0, 16)} UTC` : "—");
  const toDate = (iso) => new Date(String(iso).length === 10 ? `${iso}T00:00:00Z` : iso);
  const niceDate = (iso) => {
    if (!iso) return "—";
    const d = toDate(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  };
  const monthYear = (iso) => {
    const d = toDate(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
  };
  const list = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
  const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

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
  const NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
  function monthsLater() {
    const months = Math.floor(daysSinceHeadline() / 30.44);
    if (months < 1) return "Weeks";
    return months < NUMBER_WORDS.length ? `${NUMBER_WORDS[months]} month${months === 1 ? "" : "s"}` : `${months} months`;
  }

  // Name in title case for display ("SARAMAGO" → "Saramago"); short all-caps words stay as acronyms.
  function displayName(name) {
    const text = String(name || "").trim();
    if (!text || /[a-z]/.test(text)) return text;
    return text.replace(/[A-Z][A-Z']*/g, (w) => (w.length <= 3 ? w : w[0] + w.slice(1).toLowerCase()));
  }

  // SATCAT owner codes (https://celestrak.org/satcat/sources.php), for tooltips.
  const OWNERS = {
    US: "United States", CIS: "Russia / former Soviet Union (CIS)", PRC: "China", UK: "United Kingdom", FR: "France",
    GER: "Germany", JPN: "Japan", IND: "India", ESA: "European Space Agency", ISS: "International Space Station partners",
    POR: "Portugal", SKOR: "South Korea", NKOR: "North Korea", CA: "Canada", IT: "Italy", SPN: "Spain", ISRA: "Israel",
    NZ: "New Zealand", AUS: "Australia", BRAZ: "Brazil", UAE: "United Arab Emirates", TBD: "Owner to be determined",
    SES: "SES (satellite operator)", O3B: "O3b Networks", GLOB: "Globalstar", ORB: "Orbcomm", IRID: "Iridium",
    EUTE: "Eutelsat", ITSO: "Intelsat", EUME: "EUMETSAT", AB: "Arab Satellite Communications Organization",
    FIN: "Finland", NOR: "Norway", SWED: "Sweden", SING: "Singapore", TWN: "Taiwan", TURK: "Turkey", ARGN: "Argentina",
    LUXE: "Luxembourg", NETH: "Netherlands", SAFR: "South Africa", EGYP: "Egypt", KAZ: "Kazakhstan", IRAN: "Iran",
    MEX: "Mexico", THAI: "Thailand", INDO: "Indonesia", PHIL: "Philippines", VTNM: "Vietnam", BEL: "Belgium",
    DEN: "Denmark", SWTZ: "Switzerland", POL: "Poland", CZE: "Czech Republic", AUT: "Austria", UKR: "Ukraine",
    PAKI: "Pakistan", CHLE: "Chile", PER: "Peru", COL: "Colombia", MALA: "Malaysia", NIG: "Nigeria", SAUD: "Saudi Arabia",
    QAT: "Qatar", LTU: "Lithuania", EST: "Estonia", HUN: "Hungary", GREC: "Greece", BGD: "Bangladesh", NPL: "Nepal",
  };
  const ownerName = (code) => OWNERS[code] || code;
  const ownerHtml = (code) => (code ? `<abbr title="${esc(OWNERS[code] ? `${OWNERS[code]} (CelesTrak owner code)` : "CelesTrak owner code")}">${esc(code)}</abbr>` : "—");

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

  // Lay out cards on a 6-column grid so the last row is always filled (no lonely card, no empty slot).
  function balance(container, maxCols = 3) {
    const items = [...container.children];
    const n = items.length;
    if (!n) return;
    const cols = n === 4 ? 2 : Math.min(maxCols, n);
    const rem = n % cols;
    items.forEach((el, i) => { el.style.gridColumn = `span ${rem && i >= n - rem ? 6 / rem : 6 / cols}`; });
    container.classList.add("balanced");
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
  const tryData = (name, opts) => getData(name, opts).catch(() => null);
  async function loadManual() {
    if (!LIVE) return (SNAPSHOT.audit && SNAPSHOT.audit.manual) || [];
    return api("/api/manual").catch(() => []);
  }
  const gpredictManual = () => {
    const entries = DATA.manual.filter((m) => /gpredict/i.test(m.tool));
    return entries.find((m) => m.version === "2.7") || entries.sort((a, b) => cmpVersion(b.version, a.version))[0] || null;
  };

  // =====================================================================
  // Loading, empty and error states
  // =====================================================================
  const SKELETONS = {
    stats: '<div class="sk-grid sk-grid--stats"><div class="sk" style="height:110px"></div><div class="sk" style="height:110px"></div><div class="sk" style="height:110px"></div><div class="sk" style="height:110px"></div></div>',
    table: '<div class="sk-grid"><div class="sk" style="height:46px"></div><div class="sk" style="height:220px"></div></div>',
    cards: '<div class="sk-grid sk-grid--cards"><div class="sk" style="height:220px"></div><div class="sk" style="height:220px"></div><div class="sk" style="height:220px"></div></div>',
    dish: '<div class="sk-grid sk-grid--dish"><div class="sk" style="height:420px"></div><div class="sk" style="height:420px"></div></div>',
  };
  const skeleton = (el, kind) => { el.innerHTML = SKELETONS[kind] || SKELETONS.table; };
  function empty(el, title, message, devCommand) {
    el.innerHTML = `<div class="state"><h4>${esc(title)}</h4><p>${esc(message)}</p>
      ${devCommand && CAN_ACT ? `<p class="note">To create it: <code>${esc(devCommand)}</code></p>` : ""}</div>`;
  }
  function failure(el, title, message, retry) {
    el.innerHTML = `<div class="state state--error"><h4>${esc(title)}</h4><p>${esc(message)}</p>
      ${retry ? '<button class="btn" type="button" data-retry>Try again</button>' : ""}</div>`;
    if (retry) $("[data-retry]", el).addEventListener("click", retry);
  }
  const missing = (el, what, command) => (LIVE
    ? empty(el, `No ${what} yet`, "Re-run the evidence below to create it.", command)
    : empty(el, "Not included in this snapshot", `This report was exported before the ${what} existed.`));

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
  // Starfield: drawn once (and on resize). Denser along a diagonal band, with a few four-point sparkles.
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
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const count = Math.round(clamp((w * h) / 2200, 160, 900));
    // The band runs from lower-left to upper-right; stars cluster within ~18% of the viewport around it.
    const bandDist = (x, y) => Math.abs((y - h * 0.95) + (x * (h * 0.9)) / w) / h;
    for (let i = 0; i < count; i += 1) {
      let x = rand() * w, y = rand() * h;
      if (rand() < 0.45) {   // pull some stars into the band
        const t = rand();
        x = t * w; y = h * 0.95 - (t * h * 0.9) + (rand() - 0.5) * h * 0.3;
      }
      const inBand = bandDist(x, y) < 0.16;
      const r = rand() ** 3 * (inBand ? 1.2 : 1.0) + 0.25;
      const a = rand() * 0.55 + (inBand ? 0.25 : 0.12);
      const tint = rand() < 0.12 ? "255,200,235" : rand() < 0.22 ? "200,190,255" : "245,242,255";
      ctx.fillStyle = `rgba(${tint},${a})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    const sparkles = Math.round(clamp((w * h) / 90000, 6, 18));
    for (let i = 0; i < sparkles; i += 1) {
      const x = rand() * w, y = rand() * h, s = 3 + rand() * 5;
      ctx.strokeStyle = `rgba(255,255,255,${0.35 + rand() * 0.35})`;
      ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(x - s, y); ctx.lineTo(x + s, y); ctx.moveTo(x, y - s); ctx.lineTo(x, y + s); ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.beginPath(); ctx.arc(x, y, 0.9, 0, Math.PI * 2); ctx.fill();
    }
  }

  // =====================================================================
  // Glossary and hover/tap definitions
  // =====================================================================
  // Plain-English definitions. Shown on the Glossary page, and on hover, focus or tap in Learner mode.
  const GLOSSARY = {
    catalog: ["NORAD catalog ID", "The number the US Space Force gives each tracked object, in the order it is catalogued. Also called the catalog number or satellite number. The ISS is 25544; SARAMAGO, catalogued on 11 July 2026, is 100000."],
    tle: ["TLE", "Two-line element set: one object's orbit written as two 69-character lines of fixed-width text, a format from the 1960s. Characters 3–7 of each line hold the catalog number, so there is room for five digits."],
    omm: ["OMM", "Orbit Mean-elements Message: the same orbital elements as a TLE, written with named fields as JSON, XML, CSV or KVN. NORAD_CAT_ID is an ordinary number, so six-digit IDs fit. CelesTrak publishes six-digit objects only in this format."],
    alpha5: ["Alpha-5", "Space-Track's way of fitting numbers from 100000 to 339999 into a TLE's five characters: the first two digits become one letter (A = 10, B = 11 … Z = 33; I and O are skipped because they look like 1 and 0). 100000 is written A0000, 101650 is A1650."],
    analyst: ["Analyst IDs", "Numbers 70000–99999 are reserved for temporary 'analyst' objects: tracked, but not yet identified. That is why the catalog jumped from 69999 straight to 100000. Six-digit analyst numbers start at 270000."],
    cospar: ["COSPAR ID", "The international designator: launch year, launch number that year and a piece letter, such as 1998-067A for the ISS. TLEs write it without the century and dash: 98067A."],
    sgp4: ["SGP4", "The standard model that turns TLE or OMM data into a satellite position. python-sgp4 and satellite.js implement it; Skyfield uses python-sgp4."],
    epoch: ["Epoch", "The moment the orbit data describes. Predictions drift the further you get from it: roughly 1–3 km a day in low orbit."],
    stale: ["Stale orbit data", "Orbit data whose epoch is days or weeks old. Because SGP4 predictions drift with time, old data points an antenna at the wrong part of the sky."],
    inclination: ["Inclination", "The tilt of an orbit against the equator, in degrees. 0° circles the equator, 90° passes over both poles, and above 90° the satellite moves against Earth's rotation, as sun-synchronous orbits (about 97–98°) do."],
    eccentricity: ["Eccentricity", "How stretched an orbit is: 0 is a perfect circle, values close to 1 are long, thin ellipses. Most low-orbit satellites are below 0.01."],
    meanmotion: ["Mean motion", "How many times an object goes round Earth per day. About 15–16 is low Earth orbit; about 1 is geostationary."],
    raan: ["RAAN", "Right ascension of the ascending node: where, measured round the equator, the orbit crosses it heading north. With the inclination it fixes the orbit's plane."],
    perigee: ["Perigee and apogee", "The lowest and highest points of an orbit, given here as height above Earth's surface."],
    period: ["Orbital period", "The time one orbit takes. In low Earth orbit that is about 90–100 minutes."],
    bstar: ["B* (drag term)", "How strongly the thin upper atmosphere slows the object down, in SGP4's units. It is larger for light, low satellites."],
    leo: ["Low Earth orbit", "Orbits below about 2,000 km. Most satellites, including the ISS and SARAMAGO, are here, and drag makes their predictions go stale fastest."],
    beamwidth: ["Beamwidth", "How wide an antenna's beam is, in degrees. A narrow beam reaches farther but has to point more precisely: a 3 m S-band dish has about 3°, a VHF Yagi about 30°."],
    elevation: ["Elevation and azimuth", "Where to point an antenna. Elevation is the angle above the horizon (90° is straight up); azimuth is the compass direction (0° north, 90° east)."],
    celestrak: ["CelesTrak", "A free public source of satellite orbit data run by Dr T.S. Kelso. Most hobby, student and volunteer software downloads its data from there."],
    spacetrack: ["Space-Track", "The US Space Force's official catalog website (a free account is needed). It publishes six-digit objects as Alpha-5 TLEs as well as OMM."],
    silent: ["Silent failure", "Software getting something wrong without any error or warning, such as python-sgp4 2.12 and 2.13 reading SARAMAGO's TLE as satellite 0."],
    pin: ["Version pin", "A line in a project's dependency file that fixes a library version, such as sgp4==2.12. A pinned project keeps installing that version, old behaviour included."],
  };

  // Learner mode: dotted terms explain themselves. Saved per browser; on by default.
  const Learner = (() => {
    const KEY = "blindspot-learner";
    let on = true;
    try { on = localStorage.getItem(KEY) !== "off"; } catch (err) { on = true; }
    function apply() {
      document.documentElement.classList.toggle("learner", on);
      const btn = $("#learner-toggle");
      btn.setAttribute("aria-checked", String(on));
      btn.title = on ? "Learner mode is on: dotted terms explain themselves on hover, focus or tap"
        : "Learner mode is off: switch it on to see plain-English explanations of technical terms";
      $$(".term").forEach((t) => { t.tabIndex = on ? 0 : -1; });
    }
    function set(value) {
      on = value;
      try { localStorage.setItem(KEY, on ? "on" : "off"); } catch (err) { /* private browsing: keep it for this visit */ }
      apply();
      if (!on) Terms.hide();
    }
    function init() {
      $("#learner-toggle").addEventListener("click", () => set(!on));
      apply();
    }
    return { init, isOn: () => on };
  })();
  const term = (key, text) => `<dfn class="term" data-term="${key}" tabindex="${Learner.isOn() ? 0 : -1}">${esc(text || GLOSSARY[key][0])}</dfn>`;

  const Terms = (() => {
    const tip = $("#term-tip");
    let current = null;
    function show(el) {
      const entry = GLOSSARY[el.dataset.term];
      if (!entry || !Learner.isOn()) return;
      current = el;
      tip.innerHTML = `<b>${esc(entry[0])}</b>: ${esc(entry[1])}`;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const top = r.bottom + 8 + tip.offsetHeight > window.innerHeight ? r.top - tip.offsetHeight - 8 : r.bottom + 8;
      tip.style.left = `${clamp(r.left, 8, window.innerWidth - tip.offsetWidth - 8)}px`;
      tip.style.top = `${Math.max(8, top)}px`;
    }
    function hide() { tip.hidden = true; current = null; }
    function renderGlossary() {
      const list = $("#glossary-list"), filter = $("#glossary-filter"), count = $("#glossary-count");
      const entries = Object.entries(GLOSSARY).sort((a, b) => a[1][0].localeCompare(b[1][0]));
      list.innerHTML = entries.map(([key, [name, text]]) => `<div id="g-${key}" data-text="${esc(`${name} ${text}`.toLowerCase())}"><dt>${esc(name)}</dt><dd>${esc(text)}</dd></div>`).join("");
      const update = () => {
        const q = filter.value.trim().toLowerCase();
        let shown = 0;
        $$("div[data-text]", list).forEach((row) => { const hit = !q || row.dataset.text.includes(q); row.hidden = !hit; if (hit) shown += 1; });
        count.textContent = q ? (shown ? `${shown} of ${entries.length} terms` : `No term matches “${filter.value.trim()}”.`) : `${entries.length} terms`;
      };
      filter.addEventListener("input", update);
      update();
    }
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
      renderGlossary();
    }
    return { init, hide };
  })();

  // Copy text to the clipboard, with a fallback for pages without the async clipboard API.
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch (err) { /* use the fallback below */ }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }
  function flash(button, text) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.textContent = text;
    clearTimeout(Number(button.dataset.timer || 0));
    button.dataset.timer = String(setTimeout(() => { button.textContent = button.dataset.label; }, 1600));
  }

  // =====================================================================
  // Alpha-5 and TLE formatting (a port of blindspot/tle.py, used for display)
  // =====================================================================
  const A5 = "ABCDEFGHJKLMNPQRSTUVWXYZ";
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
  // TLE epoch field (YYDDD.DDDDDDDD) from integer microseconds since 1970, as blindspot/tle.py writes it.
  function fmtEpoch(us) {
    const year = new Date(Math.floor(us / 1000)).getUTCFullYear();
    const doy = (us - Date.UTC(year, 0, 1) * 1000) / 86400e6 + 1;
    return String(year % 100).padStart(2, "0") + doy.toFixed(8).padStart(12, "0");
  }
  // OMM EPOCH text (CelesTrak style, microseconds, UTC) from integer microseconds since 1970.
  function ommEpoch(us) {
    const ms = Math.floor(us / 1000);
    return new Date(ms).toISOString().slice(0, 19) + "." + String(us - Math.floor(us / 1e6) * 1e6).padStart(6, "0");
  }
  // "2026-12-11T18:44:58.486272+00:00" -> integer microseconds since 1970, without losing the microseconds.
  function isoToUs(text) {
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?/.exec(String(text || ""));
    if (!m) return NaN;
    return Date.parse(`${m[1]}Z`) * 1000 + Number((m[2] || "").padEnd(6, "0"));
  }
  function fmtAssumed(v) {
    if (Math.abs(v) >= 1) return null;
    return (v < 0 ? "-" : " ") + Math.abs(v).toFixed(8).slice(1);
  }
  function fmtExponent(v) {
    if (!v) return " 00000-0";
    let exp = Math.floor(Math.log10(Math.abs(v))) + 1;
    // Round half to even, as Python's round() in blindspot/tle.py does, so both write identical TLEs.
    // Number("1e-5") is the correctly rounded power of ten; 10 ** -5 is one bit off in JavaScript.
    const x = (Math.abs(v) / Number(`1e${exp}`)) * 100000;
    let mant = Math.abs(x - Math.trunc(x)) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x);
    if (mant >= 100000) { mant = Math.floor(mant / 10); exp += 1; }
    if (exp < -9 || exp > 9) return null;
    return (v < 0 ? "-" : " ") + String(mant).padStart(5, "0") + (exp < 0 ? "-" : "+") + Math.abs(exp);
  }
  function fmtIntl(id) {
    const t = String(id || "").trim();
    return (t.length >= 9 && t[4] === "-" ? `${t.slice(2, 4)}${t.slice(5, 8)}${t.slice(8)}` : t.replace("-", "")).padEnd(8).slice(0, 8);
  }
  // [line1, line2] in Space-Track's Alpha-5 form, or null if the object can't be written as a TLE.
  function objectTle(o) {
    if (!o.full) return null;
    const sat = alpha5Encode(o.catnr);
    const dot = fmtAssumed(o.mmDot), ddot = fmtExponent(o.mmDdot), bstar = fmtExponent(o.bstar);
    if (!sat || dot === null || ddot === null || bstar === null || !Number.isFinite(o.epochUs)) return null;
    const l1 = `1 ${sat}U ${fmtIntl(o.objectId)} ${fmtEpoch(o.epochUs)} ${dot} ${ddot} ${bstar} 0 ${String(o.elset % 10000).padStart(4)}`;
    const l2 = `2 ${sat} ${o.inc.toFixed(4).padStart(8)} ${o.raanDeg.toFixed(4).padStart(8)} ${o.ecc.toFixed(7).slice(2)} `
      + `${o.argpDeg.toFixed(4).padStart(8)} ${o.maDeg.toFixed(4).padStart(8)} ${o.meanMotion.toFixed(8).padStart(11)}${String(o.rev % 100000).padStart(5)}`;
    if (l1.length !== 68 || l2.length !== 68) return null;
    return [l1 + tleChecksum(l1), l2 + tleChecksum(l2)];
  }
  // A TLE line with per-field colours; the catalog-number field is highlighted (with its own padding).
  function tleHtml(line) {
    const part = (cls, a, b) => `<span class="${cls}">${esc(line.slice(a, b))}</span>`;
    if (line[0] === "1") {
      return part("tk-line", 0, 1) + line.slice(1, 2) + part("tk-slot", 2, 7) + part("tk-class", 7, 8) + " "
        + part("tk-id", 9, 17) + " " + part("tk-epoch", 18, 32) + part("tk-dim", 32, 69);
    }
    return part("tk-line", 0, 1) + line.slice(1, 2) + part("tk-slot", 2, 7) + part("tk-elem", 7, 63) + part("tk-dim", 63, 69);
  }
  function slotsHtml(text, { overflow = false, letter = false } = {}) {
    const chars = String(text).split("");
    if (overflow && chars.length > 5) {
      return `<span class="slots">${chars.slice(0, chars.length - 5).map((c) => `<span class="is-over" title="Does not fit">${c}</span>`).join("")}</span><span class="slots-gap"></span><span class="slots">${chars.slice(-5).map((c) => `<span>${c}</span>`).join("")}</span>`;
    }
    return `<span class="slots">${chars.map((c, k) => `<span class="${letter && k === 0 && /[A-Z]/.test(c) ? "is-letter" : ""}">${c}</span>`).join("")}</span>`;
  }

  // =====================================================================
  // How it works: overflow animation and the "type any number" widget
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
      caption.textContent = "100000 needs six slots.";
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
      later(() => { caption.textContent = "70000–99999: reserved"; }, 1750);
      later(() => {
        frame.innerHTML = slots("00000", true);
        spill.innerHTML = '<span class="slot">1</span>';
        caption.textContent = "100000 needs six slots.";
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
    return { init };
  })();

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
    const rows = [];
    const row = (who, what) => rows.push(`<div class="read-row"><div class="read-row__who">${who}</div><div class="read-row__what">${what}</div></div>`);
    if (n < SIX) row("TLE field (5 characters)", `${slotsHtml(digits.padStart(5, "0"))}${st("good", "fits")}`);
    else row("TLE field (5 characters)", `${slotsHtml(digits, { overflow: true })}${st("bad", `${digits.length - 5} digit${digits.length > 6 ? "s" : ""} too many`)}`);
    if (n >= SIX && a5) row(`${term("alpha5")} (Space-Track)`, `${slotsHtml(a5, { letter: true })}<span class="note">${a5[0]} = ${A5.indexOf(a5[0]) + 10}, so ${a5} = ${n}</span>`);
    if (n > ALPHA5_MAX) row(`${term("alpha5")} (Space-Track)`, st("bad", "can't be written at all: Alpha-5 stops at 339999. Only OMM can carry it."));
    if (n >= 70000 && n < SIX) row("CelesTrak", '<span class="note">Reserved range: temporary IDs for objects not yet identified.</span>');
    else row("CelesTrak TLE files", n < SIX ? st("good", "included") : `${st("bad", "not published as TLE")} <span class="note">only as ${term("omm")} (JSON, XML, CSV, KVN)</span>`);
    if (n < SIX) {
      row("python-sgp4 2.12–2.13", `<b class="mono">${n}</b> ${st("good", "correct")}`);
      row("python-sgp4 2.14+, Skyfield", `<b class="mono">${n}</b> ${st("good", "correct")}`);
      row("satellite.js (4.1.4–7.2.0)", `<b class="mono">"${digits.padStart(5, "0")}"</b> <span class="note">text, but converts to a number fine</span>`);
    } else if (a5) {
      row("python-sgp4 2.12–2.13", `<b class="mono pink">0</b> ${st("bad", "wrong satellite, no error")}`);
      row("python-sgp4 2.14+, Skyfield", `<b class="mono">${n}</b> ${st("good", "correct")}`);
      row("satellite.js (4.1.4–7.2.0)", `<b class="mono">"${a5}"</b> ${st("partial", `text that isn't a number: lookups by ${n} fail`)}`);
    } else {
      row("Every TLE parser", st("bad", "no TLE exists for this number"));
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

  // =====================================================================
  // Object details, shared by the globe panel and the drawer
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
  function describe(o) {
    if (o.catnr === SIX) {
      return `A Portuguese satellite built by LusoSpace, launched ${esc(niceDate(o.launch))}. On 11 July 2026 it became object number 100,000, the first one too big for the old format.`;
    }
    const kind = { Payload: "A satellite", "Rocket body": "A rocket body", Debris: "A piece of debris" }[o.type] || "An object";
    const ownerText = o.owner ? ownerName(o.owner) : "";
    const owner = ownerText ? ` from ${/^(United|European|International|Netherlands|Philippines|Czech)/.test(ownerText) ? "the " : ""}${esc(ownerText)}` : "";
    const launched = o.launch ? `, launched ${esc(niceDate(o.launch))}` : "";
    return `${kind}${owner}${launched}.${o.catnr >= SIX ? " Catalogued after the five-digit numbers ran out." : ""}`;
  }
  function formatsHtml(o) {
    const six = o.catnr >= SIX;
    const a5 = alpha5Encode(o.catnr);
    const old = six ? (a5 ? `<span class="lead">${a5[0]}</span>${a5.slice(1)}` : "—") : String(o.catnr).padStart(5, "0");
    return `<div class="formats">
        <div><p class="eyebrow">New format (OMM)</p><div class="formats__value">${o.catnr}</div><p>Any size of number fits.</p></div>
        <div><p class="eyebrow">Old format (TLE)</p><div class="formats__value">${old}</div>
          <p>${six ? (a5 ? "A letter replaces the first two digits. Only some tools know the trick." : "Too big even for Alpha-5. Only OMM can carry it.") : "Fits the five slots. Every tool reads it."}</p></div>
      </div>
      <p class="sat-panel__verdict">${six
        ? '<span class="dot dot--six"></span>Tools that only read the old format can\'t see this satellite.'
        : '<span class="dot dot--five"></span>Older tools can see this one.'}</p>`;
  }

  function viewLine(v, catnr, a5) {
    const parts = [];
    if (v.alpha5 === "pass") parts.push(`<span class="view__ok">TLE: reads #${catnr}</span>`);
    else if (v.alpha5 === "raw_id") parts.push(`<span class="view__warn">TLE: ID stays as text “${esc(a5 || "")}”</span>`);
    else if (v.alpha5 === "wrong_id") parts.push(`<span class="view__bad">TLE: reports #${esc(v.seen_id ?? 0)}, no error</span>`);
    else if (v.alpha5 === "crash") parts.push('<span class="view__bad">TLE: crashes</span>');
    else parts.push(`<span class="view__bad">TLE: ${esc(String(v.alpha5 || "fails").replace("_", " "))}</span>`);
    if (v.omm === "pass") parts.push('<span class="view__ok">OMM ✓</span>');
    else if (v.omm === "unsupported") parts.push('<span class="note">no OMM</span>');
    else if (v.omm) parts.push('<span class="view__bad">OMM ✗</span>');
    return parts.join(" · ");
  }
  function viewsBlock(views, auditTarget, six, catnr, a5) {
    if (!views.length) return `<p class="note">${LIVE ? "Re-test the library versions to see how each tool handles this." : "No audit results in this snapshot."}</p>`;
    if (!six) return '<p class="note">Every audited library version reads five-digit numbers correctly. The ISS is the control object in our audit.</p>';
    return `<div class="views">${views.map((lib) => `<div><div class="view__lib">${esc(lib.display_name)}</div>
      ${lib.versions.map((v) => `<div class="view__row"><span class="mono">${esc(v.version)}</span><span>${viewLine(v, catnr, a5)}</span></div>`).join("")}</div>`).join("")}</div>
      <p class="note">Measured on #${esc(auditTarget ? auditTarget.catalog_number : SIX)}; every six-digit object is encoded the same way.</p>`;
  }
  // The object's OMM record with every element we keep from CelesTrak's GP JSON, in CelesTrak's key order.
  function ommRecord(o) {
    return [
      ["OBJECT_NAME", o.name], ["OBJECT_ID", o.objectId || ""], ["EPOCH", ommEpoch(o.epochUs)],
      ["MEAN_MOTION", o.meanMotion], ["ECCENTRICITY", o.ecc], ["INCLINATION", o.inc], ["RA_OF_ASC_NODE", o.raanDeg],
      ["ARG_OF_PERICENTER", o.argpDeg], ["MEAN_ANOMALY", o.maDeg], ["NORAD_CAT_ID", o.catnr],
      ["ELEMENT_SET_NO", o.elset], ["REV_AT_EPOCH", o.rev], ["BSTAR", o.bstar],
      ["MEAN_MOTION_DOT", o.mmDot], ["MEAN_MOTION_DDOT", o.mmDdot],
    ];
  }
  const jsonValue = (v) => (typeof v === "string" ? JSON.stringify(v) : String(v));
  function ommText(o) {
    return `{\n${ommRecord(o).map(([k, v]) => `  "${k}": ${jsonValue(v)}`).join(",\n")}\n}`;
  }
  function ommHtml(o) {
    return `{\n${ommRecord(o).map(([k, v]) => `  <span class="code-key">"${k}"</span>: <span class="${k === "NORAD_CAT_ID" ? "code-hot" : typeof v === "string" ? "code-str" : "code-num"}">${esc(jsonValue(v))}</span>`).join(",\n")}\n}`;
  }
  function tleText(o) {
    const tle = objectTle(o);
    return tle ? `${o.name}\n${tle[0]}\n${tle[1]}` : null;
  }
  // Both records side by side, each with its status and a copy button.
  function recordsHtml(o) {
    const six = o.catnr >= SIX;
    const tle = objectTle(o);
    const tleStatus = !tle
      ? (o.catnr > ALPHA5_MAX ? "No TLE possible: the number is above 339999, the largest Alpha-5 can write." : "This object's data can't be written in the TLE layout.")
      : six
        ? `${term("alpha5")} form, as Space-Track writes it. ${term("celestrak")} publishes this object as OMM only, so this TLE is rebuilt here from the OMM record.`
        : "Rebuilt here from the OMM record, in the standard TLE layout. The five-digit number fits as it is.";
    return `<div class="records">
        <div class="record">
          <div class="record__head"><span class="record__title">${term("tle", "TLE")} <span class="record__tag ${six ? "is-six" : ""}">${six ? (tle ? "legacy · Alpha-5" : "legacy · not possible") : "legacy · five digits"}</span></span>
            ${tle ? `<button class="link-btn record__copy" type="button" data-copy="tle" data-catnr="${o.catnr}">Copy</button>` : ""}</div>
          ${tle ? `<pre class="codebox">${tleHtml(tle[0])}\n${tleHtml(tle[1])}</pre>` : ""}
          <p class="record__note">${tleStatus}</p>
        </div>
        <div class="record">
          <div class="record__head"><span class="record__title">${term("omm", "OMM")} <span class="record__tag">modern · JSON</span></span>
            <button class="link-btn record__copy" type="button" data-copy="omm" data-catnr="${o.catnr}">Copy</button></div>
          <pre class="codebox codebox--omm">${ommHtml(o)}</pre>
          <p class="record__note">Every element from ${term("celestrak")}'s GP record. NORAD_CAT_ID is a plain number, so any size fits.</p>
        </div>
      </div>`;
  }

  // Details below the headline facts: number slots, catalog facts, live position, orbit, library views, TLE and OMM.
  function objectDetailHtml(o, { views = [], auditTarget = null, onMap = true, records = true } = {}) {
    const six = o.catnr >= SIX;
    const a5 = alpha5Encode(o.catnr);
    const letterValue = a5 && six ? A5.indexOf(a5[0]) + 10 : null;
    const numberBlock = six ? `<div class="numbox">
        <div class="numbox__row">${slotsHtml(o.catnr, { overflow: true })}<span class="slots-label">six digits, five slots</span></div>
        ${a5 ? `<div class="numbox__row">${slotsHtml(a5, { letter: true })}<span class="slots-label">${term("alpha5")} form</span></div>
          <p class="note" style="margin:0">${esc(a5[0])} = ${letterValue}, so ${letterValue} × 10,000 + ${esc(a5.slice(1))} = ${o.catnr}.</p>`
          : '<p class="note" style="margin:0">Above the Alpha-5 range: only OMM can carry this number.</p>'}
      </div>` : `<div class="numbox"><div class="numbox__row">${slotsHtml(String(o.catnr).padStart(5, "0"))}<span class="slots-label">fits the five-character slot</span></div></div>`;

    let orbit = "", code = "";
    if (onMap) {
      const perigee = o.perigee ?? o.a * (1 - o.e) - RE;
      const apogee = o.apogee ?? o.a * (1 + o.e) - RE;
      const periodMin = o.period ?? (2 * Math.PI / o.n) / 60;
      orbit = `<div class="detail__section"><p class="eyebrow">Right now</p>
          <dl class="kv"><dt>Altitude</dt><dd data-live="alt">—</dd><dt>Over</dt><dd data-live="latlon">—</dd><dt>Speed</dt><dd data-live="speed">—</dd></dl></div>
        <div class="detail__section"><p class="eyebrow">Orbit</p>
          <dl class="kv">
            <dt>Type</dt><dd>${esc(orbitClass(o))}</dd>
            <dt>${term("perigee", "Perigee – apogee")}</dt><dd>${num(perigee)} – ${num(apogee)} km</dd>
            <dt>${term("inclination")}</dt><dd>${num(o.inc, 1)}°</dd>
            <dt>${term("period", "Period")}</dt><dd>${num(periodMin, 1)} min</dd>
            <dt>Orbit data (${term("epoch")})</dt><dd>${esc(utc(o.epoch))}</dd>
          </dl></div>`;
      if (records) code = `<div class="detail__section"><p class="eyebrow">The same orbit, two formats</p>${recordsHtml(o)}</div>`;
    }
    return `<div class="detail">
      <div class="detail__section"><p class="eyebrow">${term("catalog")}</p>${numberBlock}</div>
      <div class="detail__section"><p class="eyebrow">Catalog facts</p>
        <dl class="kv"><dt>${term("cospar")}</dt><dd>${esc(o.objectId || "—")}</dd><dt>Owner</dt><dd>${ownerHtml(o.owner)}</dd>
          <dt>Type</dt><dd>${esc(o.type || "—")}</dd><dt>Launched</dt><dd>${esc(o.launch || "—")}</dd></dl></div>
      ${orbit}
      ${onMap ? "" : '<p class="note">Not in CelesTrak\'s active-satellite list, so it isn\'t on the globe (debris and rocket bodies usually aren\'t).</p>'}
      <div class="detail__section"><p class="eyebrow">How each library reads it</p>${viewsBlock(views, auditTarget, six, o.catnr, a5)}</div>
      ${code}
    </div>`;
  }

  // =====================================================================
  // The globe
  // =====================================================================
  function countUp(el, target, format = (v) => num(v)) {
    if (REDUCED_MOTION || !Number.isFinite(target)) { el.textContent = format(target); return; }
    const start = performance.now(), duration = 1300;
    const step = (now) => {
      const k = clamp((now - start) / duration, 0, 1);
      el.textContent = format(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // A search box with a dropdown of matches, used in the hero and in the satellite panel.
  function makeFinder(input, results, { search, onPick, onMiss }) {
    let hits = [], active = -1;
    const render = () => {
      const q = input.value.trim();
      if (!q) { results.hidden = true; return; }
      hits = search(q);
      active = -1;
      results.innerHTML = hits.length
        ? hits.map((o, i) => `<li role="option"><button type="button" data-i="${i}"><span class="dot ${o.six ? "dot--six" : "dot--five"}"></span><span class="name">${esc(displayName(o.name))}</span><span class="num">${o.catnr}${o.a5 ? ` · ${o.a5}` : ""}</span></button></li>`).join("")
        : `<li class="empty">No active satellite matches “${esc(q)}”.</li>`;
      results.hidden = false;
      $$("[data-i]", results).forEach((b) => b.addEventListener("mousedown", (e) => { e.preventDefault(); pick(Number(b.dataset.i)); }));
    };
    const pick = (i) => { const o = hits[i]; if (!o) return; results.hidden = true; input.value = ""; onPick(o); };
    input.addEventListener("input", render);
    input.addEventListener("blur", () => setTimeout(() => { results.hidden = true; }, 120));
    input.addEventListener("keydown", (e) => {
      if (results.hidden || !hits.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
        $$("[data-i]", results).forEach((b, i) => b.setAttribute("aria-selected", String(i === active)));
      } else if (e.key === "Escape") { results.hidden = true; }
    });
    return {
      submit() {
        const q = input.value.trim();
        if (!q) return;
        hits = search(q);
        if (active >= 0 && hits[active]) { pick(active); return; }
        if (hits.length) pick(0);
        else onMiss(q);
      },
    };
  }

  const Sky = (() => {
    const TWO_PI = Math.PI * 2;
    const canvas = $("#sky-canvas");
    const ctx = canvas.getContext("2d");
    const stage = $("#sky-stage");
    const hero = $("#top");
    const panel = $("#sky-panel");
    const tooltip = $("#sky-tooltip");
    const SPEED = 30;           // simulated seconds per real second
    const LABELLED = new Map([[SIX, "100000"], [25544, "25544 · ISS"]]);

    let W = 0, H = 0, DPR = 1;
    let objs = [], byNumber = new Map();
    let pos = new Float64Array(0), scr = new Float32Array(0), onScreen = new Uint8Array(0);
    let views = [], auditTarget = null, counts = {};
    const view = { yaw: -0.6, pitch: 0.32, zoom: 1, targetZoom: 1 };
    let layoutT = 0, layoutTarget = 0;   // 0 = hero composition, 1 = exploring a selected satellite
    let fly = null, mode = "all", playing = !REDUCED_MOTION, simTime = Date.now(), lastFrame = 0;
    let selected = -1, hovered = -1, active = false, ready = false, rafId = 0;
    let lastPanelUpdate = 0;
    const pointers = new Map();
    let drag = null, pinchStart = null;
    let readyResolve;
    const readyPromise = new Promise((r) => { readyResolve = r; });

    // ---------- orbital mechanics (two-body: good enough to animate, not to point an antenna) ----------
    function prepare(row, fields) {
      const f = (name) => (fields[name] === undefined ? undefined : row[fields[name]]);
      const numOr = (name, d) => { const v = Number(f(name)); return Number.isFinite(v) ? v : d; };
      const n = Number(f("mean_motion")) * TWO_PI / 86400;
      const e = Number(f("eccentricity"));
      const a = Math.cbrt(MU / (n * n));
      const i = Number(f("inclination")) * DEG, raan = Number(f("ra_of_asc_node")) * DEG, w = Number(f("arg_of_pericenter")) * DEG;
      const cO = Math.cos(raan), sO = Math.sin(raan), cw = Math.cos(w), sw = Math.sin(w), ci = Math.cos(i), si = Math.sin(i);
      const catnr = Number(f("catalog_number"));
      const epochUs = f("epoch") !== undefined ? isoToUs(f("epoch"))
        : f("epoch_us") !== undefined ? Number(f("epoch_us")) : Number(f("epoch_s")) * 1e6;
      const epochMs = epochUs / 1000;
      const a5 = catnr >= SIX ? alpha5Encode(catnr) : null;
      return {
        catnr, a5, name: f("name") || `#${catnr}`, objectId: f("object_id"), type: f("type"),
        owner: f("owner"), launch: f("launch_date"), epochUs, epochMs, epoch: `${ommEpoch(epochUs)}+00:00`,
        inc: Number(f("inclination")), ecc: e, meanMotion: Number(f("mean_motion")),
        raanDeg: Number(f("ra_of_asc_node")), argpDeg: Number(f("arg_of_pericenter")), maDeg: Number(f("mean_anomaly")),
        full: fields.bstar !== undefined,
        bstar: numOr("bstar", 0), mmDot: numOr("mean_motion_dot", 0), mmDdot: numOr("mean_motion_ddot", 0),
        elset: numOr("element_set_no", 999), rev: numOr("rev_at_epoch", 0),
        apogee: f("apogee_km") ?? null, perigee: f("perigee_km") ?? null, period: f("period_min") ?? null,
        six: catnr >= SIX, n, e, a, b: a * Math.sqrt(1 - e * e), M0: Number(f("mean_anomaly")) * DEG,
        Px: cO * cw - sO * sw * ci, Py: sO * cw + cO * sw * ci, Pz: sw * si,
        Qx: -cO * sw - sO * cw * ci, Qy: -sO * sw + cO * cw * ci, Qz: cw * si,
        alpha: 1, search: `${String(f("name") || "").toLowerCase()} ${catnr} ${a5 ? a5.toLowerCase() : ""} ${String(f("object_id") || "").toLowerCase()}`,
      };
    }
    function solveKepler(M, e) {
      let E = e < 0.8 ? M : Math.PI;
      for (let k = 0; k < 8; k += 1) {
        const f = E - e * Math.sin(E) - M;
        E -= f / (1 - e * Math.cos(E));
        if (Math.abs(f) < 1e-9) break;
      }
      return E;
    }
    function eci(o, t, out, off) {
      let M = (o.M0 + o.n * ((t - o.epochMs) / 1000)) % TWO_PI;
      if (M < 0) M += TWO_PI;
      const E = o.e < 1e-4 ? M : solveKepler(M, o.e);
      const xp = o.a * (Math.cos(E) - o.e), yp = o.b * Math.sin(E);
      out[off] = o.Px * xp + o.Qx * yp;
      out[off + 1] = o.Py * xp + o.Qy * yp;
      out[off + 2] = o.Pz * xp + o.Qz * yp;
    }
    const gmst = (t) => ((((280.46061837 + 360.98564736629 * (t / 86400000 + 2440587.5 - 2451545.0)) % 360) + 360) % 360) * DEG;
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

    // ---------- layout: the whole planet beside the copy (desktop) or above it (narrow), or beside the panel ----------
    // The copy's box is measured on resize, so the planet always fits in the space the text leaves free.
    let heroBox = null;
    const stacked = () => W < 900;
    const callout = $("#globe-callout");
    function measureHero() {
      const navH = $("#top-nav").offsetHeight || 60;
      if (stacked()) {
        heroBox = { left: 0, top: navH + 12, width: W, height: Math.min(W * 0.92, 520) - 4 };
      } else {
        const copy = $("#hero-copy").getBoundingClientRect(), st = stage.getBoundingClientRect();
        const left = Math.max(copy.right - st.left + 24, W * 0.4);
        // Leave room under the planet for the callout line, and below that for the legend and controls.
        heroBox = { left, top: navH, width: Math.max(W - left - 24, 200), height: Math.max(H - navH - 132, 200) };
      }
      placeCallout();
    }
    // The callout sits centred directly beneath the planet's halo, in either layout.
    function placeCallout() {
      const width = stacked() ? Math.min(W - 32, 560) : Math.min(heroBox.width - 40, 520);
      const hR = Math.min(heroBox.width, heroBox.height) / 2;
      callout.style.width = `${width}px`;
      callout.style.left = `${heroBox.left + (heroBox.width - width) / 2}px`;
      callout.style.top = `${heroBox.top + heroBox.height / 2 + hR + 6}px`;
      stage.style.setProperty("--callout-h", `${callout.offsetHeight}px`);
    }
    function layoutAt(t) {
      if (!heroBox) measureHero();
      // 1.16 × Earth's radius leaves room for the shell of low-orbit satellites around it.
      const hR = Math.min(heroBox.width, heroBox.height) / 2 / 1.16;
      const hx = heroBox.left + heroBox.width / 2, hy = heroBox.top + heroBox.height / 2;
      let eR = hR, ex = hx, ey = hy;
      if (!stacked()) {
        const navH = heroBox.top, avail = W - (Math.min(400, W * 0.36) + 32);
        eR = Math.min((H - navH) * 0.32, avail * 0.3); ex = avail / 2 + 8; ey = navH + (H - navH) * 0.5;
      }
      const k = REDUCED_MOTION ? Math.round(t) : t * t * (3 - 2 * t);
      return { R: lerp(hR, eR, k), cx: lerp(hx, ex, k), cy: lerp(hy, ey, k) };
    }
    let cyw = 1, syw = 0, cp = 1, sp = 0, scale = 1, cx = 0, cy = 0, Rpx = 1;
    function updateViewTransform() {
      cyw = Math.cos(view.yaw); syw = Math.sin(view.yaw); cp = Math.cos(view.pitch); sp = Math.sin(view.pitch);
      const L = layoutAt(layoutT);
      Rpx = L.R * view.zoom; cx = L.cx; cy = L.cy;
      scale = Rpx / RE;
    }
    // Screen x, y and depth (negative = facing the viewer). Returns squared distance from the centre in km.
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
      measureHero();
      if (ready && !rafId) drawFrame(performance.now(), true);
    }

    // ---------- the planet: ocean, soft teal land/cloud shapes, night side and atmosphere ----------
    const BLOBS = (() => {
      let seed = 11;
      const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const out = [];
      const add = (lat, lon, radDeg, a, cloud) => {
        const la = lat * DEG, lo = lon * DEG;
        out.push({ x: Math.cos(la) * Math.cos(lo), y: Math.cos(la) * Math.sin(lo), z: Math.sin(la), sinR: Math.sin(radDeg * DEG), a, cloud });
      };
      for (let c = 0; c < 12; c += 1) {
        const lat0 = (r() * 2 - 1) * 58, lon0 = r() * 360, size = 7 + r() * 11, n = 5 + Math.floor(r() * 8);
        for (let k = 0; k < n; k += 1) add(lat0 + (r() * 2 - 1) * size, lon0 + (r() * 2 - 1) * size * 1.5, size * (0.4 + r() * 0.6), 0.55 + r() * 0.3, false);
      }
      for (let k = 0; k < 34; k += 1) add((r() * 2 - 1) * 72, r() * 360, 2.5 + r() * 6, 0.18 + r() * 0.2, true);
      return out;
    })();
    function drawEarth(g) {
      const R = Rpx;
      if (cx + R < -50 || cx - R > W + 50 || cy - R > H + 50) return;
      const glow = ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.16);
      glow.addColorStop(0, "rgba(170,160,255,0.45)");
      glow.addColorStop(1, "rgba(170,160,255,0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.16, 0, TWO_PI); ctx.fill();

      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TWO_PI); ctx.clip();
      const ocean = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.05, cx, cy, R * 1.05);
      ocean.addColorStop(0, "#4a78d8"); ocean.addColorStop(0.45, "#2a4a9e"); ocean.addColorStop(0.85, "#18266a"); ocean.addColorStop(1, "#101848");
      ctx.fillStyle = ocean;
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
      const cg = Math.cos(g), sg = Math.sin(g);
      for (const pass of [0, 1]) {
        for (const b of BLOBS) {
          const x = b.x * cg - b.y * sg, y = b.x * sg + b.y * cg;
          project(x * RE, y * RE, b.z * RE, tmpS, 0);
          const facing = -tmpS[2] / RE;
          if (facing <= 0.02) continue;
          const major = b.sinR * R * (pass ? 1 : 1.45);
          const minor = major * facing;
          const fade = clamp(facing * 2.2, 0, 1);
          const alpha = b.a * fade * (pass ? 1 : 0.32);
          ctx.fillStyle = b.cloud ? `rgba(220,235,255,${alpha * 0.45})` : `rgba(79,179,165,${alpha * 0.7})`;
          ctx.beginPath();
          ctx.ellipse(tmpS[0], tmpS[1], Math.max(minor, 0.5), Math.max(major, 0.5), Math.atan2(tmpS[1] - cy, tmpS[0] - cx), 0, TWO_PI);
          ctx.fill();
        }
      }
      const shade = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.45, R * 0.5, cx, cy, R * 1.2);
      shade.addColorStop(0, "rgba(5,4,24,0)"); shade.addColorStop(1, "rgba(5,4,24,0.72)");
      ctx.fillStyle = shade;
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
      ctx.restore();
      ctx.strokeStyle = "rgba(205,210,255,0.55)"; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TWO_PI); ctx.stroke();
    }

    function drawPoints(front) {
      const margin = 12;
      // five-digit: small white squares, one path
      const fiveAlpha = objs.find((o) => !o.six)?.alpha ?? 1;
      ctx.fillStyle = `rgba(240,238,255,${(front ? 0.85 : 0.35) * fiveAlpha})`;
      ctx.beginPath();
      for (let i = 0; i < objs.length; i += 1) {
        const o = objs[i];
        if (o.six || !onScreen[i] || o.alpha < 0.05 || (scr[i * 3 + 2] < 0) !== front) continue;
        const x = scr[i * 3], y = scr[i * 3 + 1];
        if (x < -margin || x > W + margin || y < -margin || y > H + margin) continue;
        ctx.rect(x - 0.9, y - 0.9, 1.8, 1.8);
      }
      ctx.fill();
      // six-digit: pink with a soft glow, drawn on top
      for (const layer of [0, 1]) {
        ctx.beginPath();
        for (let i = 0; i < objs.length; i += 1) {
          const o = objs[i];
          if (!o.six || !onScreen[i] || o.alpha < 0.02 || (scr[i * 3 + 2] < 0) !== front) continue;
          const x = scr[i * 3], y = scr[i * 3 + 1];
          if (x < -margin || x > W + margin || y < -margin || y > H + margin) continue;
          const r = layer ? 1.4 : 2.8;
          ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TWO_PI);
        }
        const a = objs.find((o) => o.six)?.alpha ?? 1;
        ctx.fillStyle = layer ? `rgba(255,95,184,${(front ? 1 : 0.45) * a})` : `rgba(255,95,184,${(front ? 0.16 : 0.06) * a})`;
        ctx.fill();
      }
    }
    function drawOrbit(i, front, style) {
      const o = objs[i];
      const periodMs = (TWO_PI / o.n) * 1000;
      const steps = 200;
      ctx.lineWidth = style === "selected" ? 1.4 : 1;
      ctx.strokeStyle = style === "selected" ? `rgba(255,95,184,${front ? 0.9 : 0.3})` : `rgba(255,255,255,${front ? 0.4 : 0.14})`;
      ctx.setLineDash(style === "selected" ? (front ? [] : [3, 4]) : [1.5, 4]);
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
        ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(scr[hovered * 3], scr[hovered * 3 + 1], 6, 0, TWO_PI); ctx.stroke();
      }
      if (selected >= 0 && onScreen[selected]) {
        const pulse = REDUCED_MOTION ? 0 : (Math.sin(now / 320) + 1) * 1.5;
        const x = scr[selected * 3], y = scr[selected * 3 + 1];
        const color = objs[selected].six ? "255,95,184" : "255,255,255";
        ctx.strokeStyle = `rgba(${color},1)`; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(x, y, 7 + pulse, 0, TWO_PI); ctx.stroke();
        ctx.strokeStyle = `rgba(${color},0.45)`;
        ctx.beginPath(); ctx.arc(x, y, 13 + pulse, 0, TWO_PI); ctx.stroke();
      }
      ctx.strokeStyle = "rgba(244,241,255,0.85)"; ctx.lineWidth = 1;
      for (const n of Bookmarks.numbers()) {
        const i = byNumber.get(n);
        if (i === undefined || i === selected || !onScreen[i] || objs[i].alpha < 0.3) continue;
        ctx.beginPath(); ctx.arc(scr[i * 3], scr[i * 3 + 1], 4.5, 0, TWO_PI); ctx.stroke();
      }
      ctx.font = "500 10.5px ui-monospace, Menlo, Consolas, monospace";
      for (const [n, label] of LABELLED) {
        const i = byNumber.get(n);
        if (i === undefined || !onScreen[i] || objs[i].alpha < 0.3) continue;
        const x = scr[i * 3], y = scr[i * 3 + 1];
        if (x < 0 || x > W || y < 0 || y > H) continue;
        ctx.fillStyle = objs[i].six ? "rgba(255,95,184,0.95)" : "rgba(244,241,255,0.85)";
        ctx.fillText(label, x + 10, y - 10);
      }
    }
    // Three views: "all", "six" (only six-digit numbers) and "legacy" (what older software sees: no six-digit numbers).
    const targetAlpha = (o) => (mode === "legacy" ? (o.six ? 0 : 1) : mode === "six" ? (o.six ? 1 : 0) : 1);

    function drawFrame(now, still = false) {
      const dt = lastFrame ? clamp((now - lastFrame) / 1000, 0, 0.1) : 0;
      lastFrame = now;
      if (playing && !still) simTime += dt * 1000 * SPEED;
      if (fly) {
        const k = clamp((now - fly.start) / fly.duration, 0, 1);
        const e = 1 - Math.pow(1 - k, 3);
        view.yaw = fly.fromYaw + (fly.toYaw - fly.fromYaw) * e;
        view.pitch = fly.fromPitch + (fly.toPitch - fly.fromPitch) * e;
        if (k >= 1) fly = null;
      }
      const ease = still ? 1 : clamp(dt * 3.2, 0, 1);
      layoutT += (layoutTarget - layoutT) * (REDUCED_MOTION ? 1 : ease);
      if (Math.abs(layoutTarget - layoutT) < 0.002) layoutT = layoutTarget;
      view.zoom += (view.targetZoom - view.zoom) * (still ? 1 : clamp(dt * 8, 0, 1));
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
      const ref = byNumber.get(SIX);
      if (ref !== undefined && ref !== selected && mode !== "legacy") drawOrbit(ref, false, "ref");
      if (selected >= 0) drawOrbit(selected, false, "selected");
      drawPoints(false);
      drawEarth(g);
      if (ref !== undefined && ref !== selected && mode !== "legacy") drawOrbit(ref, true, "ref");
      if (selected >= 0) drawOrbit(selected, true, "selected");
      drawPoints(true);
      drawMarkers(now);
      if (selected >= 0 && now - lastPanelUpdate > 500) { lastPanelUpdate = now; fillLive(panel, objs[selected], simTime); }
    }
    function loop(now) { drawFrame(now); rafId = active ? requestAnimationFrame(loop) : 0; }
    function startLoop() { if (!rafId && active && ready) { lastFrame = 0; rafId = requestAnimationFrame(loop); } }
    const redraw = () => { if (!rafId && ready) drawFrame(performance.now(), true); };

    // ---------- picking & interaction ----------
    function pick(x, y, radius = 10) {
      let best = -1, bestD = radius * radius;
      for (let i = 0; i < objs.length; i += 1) {
        if (!onScreen[i] || objs[i].alpha < 0.5) continue;
        const dx = scr[i * 3] - x, dy = scr[i * 3 + 1] - y;
        const d = dx * dx + dy * dy - (scr[i * 3 + 2] < 0 ? 4 : 0) - (objs[i].six ? 6 : 0);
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
      tooltip.innerHTML = `${esc(displayName(o.name))}<span class="mono${o.six ? " pink" : ""}">#${o.catnr}</span>`;
      tooltip.style.left = `${Math.max(0, Math.min(p.x, W - 200))}px`;
      tooltip.style.top = `${p.y}px`;
      tooltip.hidden = false;
    }
    const zoomBy = (factor) => { view.targetZoom = clamp(view.targetZoom * factor, 0.5, 4); startLoop(); redraw(); };

    function bindInteraction() {
      canvas.addEventListener("pointerdown", (event) => {
        pointers.set(event.pointerId, localPoint(event));
        if (pointers.size === 1) drag = { ...localPoint(event), moved: false, yaw: view.yaw, pitch: view.pitch, id: event.pointerId };
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinchStart = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: view.targetZoom };
          drag = null;
        }
      });
      canvas.addEventListener("pointermove", (event) => {
        const p = localPoint(event);
        if (pointers.has(event.pointerId)) pointers.set(event.pointerId, p);
        if (pinchStart && pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          view.targetZoom = clamp(pinchStart.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / Math.max(pinchStart.dist, 1)), 0.5, 4);
          return;
        }
        if (drag) {
          const dx = p.x - drag.x, dy = p.y - drag.y;
          if (!drag.moved && Math.hypot(dx, dy) > 4) {
            drag.moved = true; canvas.classList.add("is-dragging"); fly = null;
            try { canvas.setPointerCapture(drag.id); } catch (_) { /* pointer already released */ }
          }
          if (drag.moved) {
            view.yaw = drag.yaw + dx * 0.005;
            view.pitch = clamp(drag.pitch + dy * 0.005, -1.3, 1.3);
            redraw();
            tooltip.hidden = true;
          }
          return;
        }
        if (event.pointerType === "touch") return;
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
          const i = pick(p.x, p.y, event.pointerType === "touch" ? 20 : 10);
          if (i >= 0) select(i, { flyTo: false });
        }
        drag = null;
      };
      canvas.addEventListener("pointerup", end);
      canvas.addEventListener("pointercancel", (event) => { pointers.delete(event.pointerId); drag = null; pinchStart = null; canvas.classList.remove("is-dragging"); });
      canvas.addEventListener("pointerleave", () => { if (!drag) { hovered = -1; tooltip.hidden = true; } });
      // Plain scrolling scrolls the page; Ctrl/⌘ + scroll (and trackpad pinch, which sets ctrlKey) zooms.
      canvas.addEventListener("wheel", (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        zoomBy(Math.exp(-event.deltaY * 0.0015));
      }, { passive: false });
      canvas.addEventListener("keydown", (event) => {
        const keys = { ArrowLeft: [-0.08, 0], ArrowRight: [0.08, 0], ArrowUp: [0, -0.08], ArrowDown: [0, 0.08] };
        if (keys[event.key]) {
          event.preventDefault(); fly = null;
          view.yaw += keys[event.key][0];
          view.pitch = clamp(view.pitch + keys[event.key][1], -1.3, 1.3);
        } else if (event.key === "+" || event.key === "=") { zoomBy(1.2); }
        else if (event.key === "-" || event.key === "_") { zoomBy(1 / 1.2); }
        else if (event.key === "Escape" && selected >= 0) { event.preventDefault(); deselect(); }
        else return;
        redraw();
      });
      $("#sky-play").addEventListener("click", () => setPlaying(!playing));
      const ro = new ResizeObserver(() => { if (active) resize(); });
      ro.observe(stage);
      ro.observe($("#hero-copy"));
    }

    function setPlaying(value) {
      playing = value;
      const btn = $("#sky-play");
      btn.textContent = playing ? "Pause" : "Play";
      btn.setAttribute("aria-pressed", String(!playing));
      startLoop();
    }
    function setMode(next) {
      mode = next;
      const note = $("#sky-legacy-note");
      if (mode === "legacy") {
        note.innerHTML = `<strong>${num(counts.six_digit_active)} satellites just disappeared.</strong> This is the sky in older software: they're missing from TLE files, or all labelled #0 by sgp4 ≤ 2.13. No error, no warning.`;
        note.hidden = false;
        if (selected >= 0 && objs[selected].six) deselect();
      } else if (mode === "six") {
        note.innerHTML = `<strong>Only the ${num(counts.six_digit_active)} six-digit satellites.</strong> Every one was catalogued after 11 July 2026, as #100000 or higher: these are the ones older software can't see.`;
        note.hidden = false;
        if (selected >= 0 && !objs[selected].six) deselect();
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
      fly = { start: performance.now(), duration: REDUCED_MOTION ? 1 : 1100, fromYaw: view.yaw, toYaw: view.yaw + delta,
              fromPitch: view.pitch, toPitch: clamp(pitch, -1.3, 1.3) };
      if (!active) { fly = null; view.yaw += delta; view.pitch = clamp(pitch, -1.3, 1.3); }
      startLoop();
    }
    // Turn the planet so the object faces the viewer, and zoom out enough for high orbits.
    function flyToObject(i) {
      eci(objs[i], simTime, tmp3, 0);
      const [x, y, z] = tmp3;
      flyToAngles(Math.atan2(-x, -y), Math.atan2(z, Math.hypot(x, y)));
      const r = Math.hypot(x, y, z);
      view.targetZoom = clamp(RE / r * 1.0, 0.18, 1);
    }

    // ---------- legend and panel ----------
    function renderLegend() {
      const pct = counts.active_total ? (counts.six_digit_active / counts.active_total) * 100 : 0;
      const views = [["all", "All"], ["six", "Six-digit only"], ["legacy", "As older software sees it"]];
      $("#sky-legend").innerHTML = `
        <div class="legend-row"><span class="dot dot--five"></span>Older tools can see these <b>${mode === "six" ? "hidden" : num(counts.five_digit_active)}</b></div>
        <div class="legend-row"><span class="dot dot--six"></span>Older tools can't see these <b>${mode === "legacy" ? "hidden" : num(counts.six_digit_active)}</b></div>
        <div class="view-switch" role="group" aria-label="Which satellites the globe shows">${views.map(([key, label]) =>
          `<button type="button" class="view-switch__btn" data-view="${key}" aria-pressed="${mode === key}">${label}</button>`).join("")}</div>
        ${Bookmarks.numbers().length ? '<div class="legend-row"><span class="dot dot--ring"></span>Your bookmarks</div>' : ""}
        <div class="legend-note">Every satellite in CelesTrak's active list: ${num(pct, 1)}% have six-digit numbers.</div>`;
      $$("[data-view]", $("#sky-legend")).forEach((btn) => btn.addEventListener("click", () => setMode(btn.dataset.view)));
    }

    // What a query is: a catalog number (OMM, or a zero-padded TLE field), an Alpha-5 TLE ID, a pasted TLE line,
    // a COSPAR ID (1998-067A or the TLE form 98067A), or part of a name.
    function parseQuery(q) {
      let text = q.trim();
      const tleLine = /^[12]\s+([0-9A-Z]{5})/i.exec(text);
      if (tleLine && text.length > 20) text = tleLine[1];
      if (/^\d{1,9}$/.test(text)) return { kind: "number", n: Number(text), text };
      if (/^[A-Z]\d{4}$/i.test(text)) {
        const letter = text[0].toUpperCase();
        if (letter === "I" || letter === "O") return { kind: "bad-alpha5", text };
        return { kind: "alpha5", n: (A5.indexOf(letter) + 10) * 10000 + Number(text.slice(1)), text: text.toUpperCase() };
      }
      let m = /^(\d{4})-?(\d{3})([A-Z]{0,3})$/i.exec(text);
      if (!m && (m = /^(\d{2})(\d{3})([A-Z]{1,3})$/i.exec(text))) m = [m[0], `${Number(m[1]) < 57 ? 20 : 19}${m[1]}`, m[2], m[3]];
      if (m) return { kind: "cospar", id: `${m[1]}-${m[2]}${m[3].toUpperCase()}`, text };
      return { kind: "name", text: text.toLowerCase() };
    }
    function search(q) {
      const query = parseQuery(q);
      if (!query.text) return [];
      const out = [];
      const add = (i) => { if (i !== undefined && !out.includes(objs[i])) out.push(objs[i]); };
      if (query.kind === "number" || query.kind === "alpha5") add(byNumber.get(query.n));
      if (query.kind === "bad-alpha5") return [];
      if (query.kind === "cospar") {
        for (let i = 0; i < objs.length && out.length < 8; i += 1) if ((objs[i].objectId || "").toUpperCase().startsWith(query.id)) add(i);
        return out;
      }
      if (query.kind === "number") {
        // A zero-padded number is a TLE field ("00005" is #5): exact match only. Otherwise also offer
        // numbers that start with these digits ("1000" finds 100000 onwards).
        if (!query.text.startsWith("0")) {
          for (let i = 0; i < objs.length && out.length < 8; i += 1) if (String(objs[i].catnr).startsWith(query.text)) add(i);
        }
        return out;
      }
      const needle = query.kind === "name" ? query.text : q.trim().toLowerCase();
      for (let i = 0; i < objs.length && out.length < 8; i += 1) if (objs[i].search.includes(needle)) add(i);
      return out;
    }
    function missMessage(q) {
      const query = parseQuery(q);
      const total = num(objs.length);
      if (query.kind === "bad-alpha5") return `“${q.trim()}” isn't an Alpha-5 ID: Alpha-5 skips the letters I and O, because they look like 1 and 0.`;
      if (query.kind === "number" || query.kind === "alpha5") {
        const n = query.n;
        if (n >= 70000 && n < SIX) return `#${n} is in the range 70000–99999, reserved for temporary analyst IDs, so no permanent satellite has it.`;
        const forms = n >= SIX ? (n <= ALPHA5_MAX ? ` (TLE form ${alpha5Encode(n)})` : " (too big for any TLE: OMM only)") : "";
        return `#${n}${forms} isn't one of the ${total} active satellites on the globe. Debris, rocket bodies, re-entered and not-yet-catalogued objects aren't shown.`;
      }
      if (query.kind === "cospar") return `No active satellite on the globe has the COSPAR ID ${query.id}.`;
      return `No active satellite matches “${q.trim()}”. Try a catalog number, an Alpha-5 ID such as A0000, or a COSPAR ID such as 2026-067.`;
    }
    function randomSix() {
      const six = [];
      objs.forEach((o, i) => { if (o.six && i !== selected) six.push(i); });
      return six[Math.floor(Math.random() * six.length)];
    }

    function renderPanel(i) {
      const o = objs[i];
      panel.innerHTML = `
        <div class="sat-panel__head"><p class="eyebrow">Selected satellite</p><button class="icon-btn" type="button" id="sky-close" aria-label="Close and return to the overview">×</button></div>
        <form class="sat-panel__find" id="panel-find" role="search" autocomplete="off">
          <div class="finder__field">
            <label class="visually-hidden" for="panel-search">Find another satellite by catalog number, Alpha-5 ID, COSPAR ID or name</label>
            <input class="finder__input" id="panel-search" type="search" placeholder="Search again: 25544, A0000, 2026-067…">
            <ul class="finder__results" id="panel-results" role="listbox" hidden></ul>
          </div>
          <button class="btn btn--small" type="submit">Find</button>
        </form>
        <p class="finder__msg" id="panel-msg" role="status"></p>
        <h2 class="sat-panel__name">${esc(displayName(o.name))}</h2>
        <p class="sat-panel__desc">${describe(o)}</p>
        <div class="sat-panel__actions">
          ${Bookmarks.buttonHtml(o)}
          <button class="link-btn" type="button" id="sky-another">Pick another one →</button>
          ${LIVE ? '<button class="link-btn" type="button" data-act="pass">Check its next pass →</button>' : ""}
        </div>
        ${formatsHtml(o)}
        ${recordsHtml(o)}
        <details class="more"><summary>Position, orbit and how each library reads it</summary>
          ${objectDetailHtml(o, { views, auditTarget, records: false })}
        </details>`;
      $("#sky-close").addEventListener("click", deselect);
      $("#sky-another").addEventListener("click", () => select(randomSix()));
      const pass = panel.querySelector('[data-act="pass"]');
      if (pass) pass.addEventListener("click", () => Dish.openFor(o.catnr));
      const finder = makeFinder($("#panel-search"), $("#panel-results"), {
        search, onPick: (hit) => select(byNumber.get(hit.catnr)), onMiss: (q) => { $("#panel-msg").textContent = missMessage(q); },
      });
      $("#panel-find").addEventListener("submit", (e) => { e.preventDefault(); $("#panel-msg").textContent = ""; finder.submit(); });
      panel.scrollTop = 0;
      fillLive(panel, o, simTime);
    }
    function select(i, { flyTo = true } = {}) {
      if (i === undefined || i < 0 || i >= objs.length) return;
      if ((mode === "legacy" && objs[i].six) || (mode === "six" && !objs[i].six)) setMode("all");
      selected = i;
      layoutTarget = 1;
      hero.classList.add("is-exploring");
      panel.hidden = false;
      renderPanel(i);
      if (flyTo) flyToObject(i);
      else view.targetZoom = Math.min(view.targetZoom, 1);
      startLoop();
      redraw();
    }
    function deselect() {
      selected = -1;
      layoutTarget = 0;
      view.targetZoom = 1;
      hero.classList.remove("is-exploring");
      panel.hidden = true;
      startLoop();
      redraw();
      canvas.focus({ preventScroll: true });
    }

    function load(sky) {
      const toObjs = (rows, fieldList) => {
        const fields = Object.fromEntries((fieldList || []).map((name, k) => [name, k]));
        return (rows || []).map((row) => prepare(row, fields));
      };
      objs = toObjs(sky.objects, sky.fields).concat(toObjs(sky.objects_compact, sky.compact_fields))
        .filter((o) => Number.isFinite(o.a) && Number.isFinite(o.epochMs));
      objs.sort((a, b) => a.catnr - b.catnr);
      byNumber = new Map(objs.map((o, i) => [o.catnr, i]));
      pos = new Float64Array(objs.length * 3);
      scr = new Float32Array(objs.length * 3);
      onScreen = new Uint8Array(objs.length);
      views = sky.library_views || [];
      auditTarget = sky.audit_target || null;
      counts = { ...sky.counts };
      ready = true;
      $("#sky-loading").classList.add("is-done");
      renderLegend();
      resize();
      setPlaying(playing);
      const hint = $("#sky-hint");
      if (REDUCED_MOTION) hint.querySelector("button").textContent = "Play";
      readyResolve(true);
    }
    async function init() {
      bindInteraction();
      const finder = makeFinder($("#sky-search"), $("#sky-results"), {
        search: (q) => (ready ? search(q) : []),
        onPick: (o) => select(byNumber.get(o.catnr)),
        onMiss: (q) => { $("#finder-msg").textContent = missMessage(q); },
      });
      $("#finder").addEventListener("submit", (e) => { e.preventDefault(); $("#finder-msg").textContent = ""; if (ready) finder.submit(); });
      $("#sky-random").addEventListener("click", () => { if (ready) select(randomSix()); });
      try {
        load(await getData("sky"));
      } catch (err) {
        $("#sky-loading").classList.add("is-done");
        $("#finder-msg").textContent = err.status === 404
          ? (LIVE ? "No satellite data yet: re-download the catalog in the evidence section." : "The globe isn't included in this snapshot.")
          : `Couldn't load the globe: ${err.message}`;
        readyResolve(false);
      }
    }
    function setActive(on) {
      if (on === active) return;
      active = on;
      if (on) { resize(); startLoop(); } else { tooltip.hidden = true; }
    }
    function selectByNumber(n) {
      const i = byNumber.get(Number(n));
      if (i === undefined) return false;
      select(i);
      return true;
    }
    function refresh() {
      if (!ready) return;
      renderLegend();
      if (selected >= 0) $$("[data-bookmark]", panel).forEach((b) => Bookmarks.paint(b));
      if (!rafId) drawFrame(performance.now(), true);
    }
    return {
      init, setActive, selectByNumber, ready: readyPromise, fillLive, refresh,
      get: (n) => { const i = byNumber.get(Number(n)); return i === undefined ? null : objs[i]; },
      context: () => ({ views, auditTarget, counts }),
    };
  })();

  // Object details as a side panel (desktop) or bottom sheet (phones), opened from tables.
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
      $("#drawer-title").textContent = `Satellite #${catnr}`;
      body.innerHTML = `<h2 class="sat-panel__name">${esc(displayName(item.name))}</h2>
        <p class="sat-panel__desc">${describe(item)}</p>${formatsHtml(item)}
        <div class="detail__actions">
          ${o ? Bookmarks.buttonHtml(o) : ""}
          ${o ? '<button class="btn btn--light btn--small" type="button" data-act="map">Show on the globe</button>' : ""}
          ${LIVE && o ? '<button class="btn btn--small" type="button" data-act="pass">Check its next pass</button>' : ""}
        </div>
        <div class="more">${objectDetailHtml(o || item, { views, auditTarget, onMap: !!o })}</div>`;
      root.hidden = false;
      $("#drawer-close").focus();
      clearInterval(timer);
      if (o) {
        Sky.fillLive(body, o, Date.now());
        timer = setInterval(() => Sky.fillLive(body, o, Date.now()), 1000);
        body.querySelector('[data-act="map"]').addEventListener("click", () => {
          close();
          Router.go("top");
          Sky.selectByNumber(catnr);
        });
        const pass = body.querySelector('[data-act="pass"]');
        if (pass) pass.addEventListener("click", () => { close(); Dish.openFor(catnr); });
      }
    }
    function init() {
      $("#drawer-close").addEventListener("click", close);
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !root.hidden) close(); });
    }
    return { init, open };
  })();

  // =====================================================================
  // Bookmarks: saved satellites, kept in this browser's local storage
  // =====================================================================
  const Bookmarks = (() => {
    const KEY = "blindspot-bookmarks";
    let list = [], storageOk = true;
    function read() {
      try {
        const raw = JSON.parse(localStorage.getItem(KEY) || "[]");
        list = Array.isArray(raw) ? raw.filter((b) => b && Number.isInteger(b.catnr) && b.catnr > 0)
          .map((b) => ({ catnr: b.catnr, name: String(b.name || `#${b.catnr}`), savedAt: String(b.savedAt || "") })) : [];
      } catch (err) { list = []; storageOk = false; }
    }
    function write() {
      try { localStorage.setItem(KEY, JSON.stringify(list)); storageOk = true; } catch (err) { storageOk = false; }
    }
    const has = (catnr) => list.some((b) => b.catnr === catnr);
    const numbers = () => list.map((b) => b.catnr);
    function changed() {
      write();
      updateCount();
      $$("[data-bookmark]").forEach(paint);
      Sky.refresh();
      render();
    }
    function toggle(o) {
      if (has(o.catnr)) list = list.filter((b) => b.catnr !== o.catnr);
      else list.unshift({ catnr: o.catnr, name: o.name, savedAt: new Date().toISOString() });
      changed();
    }
    function remove(catnr) { list = list.filter((b) => b.catnr !== catnr); changed(); }
    function buttonHtml(o) {
      const on = has(o.catnr);
      return `<button class="btn btn--small bookmark-btn${on ? " is-on" : ""}" type="button" data-bookmark="${o.catnr}" aria-pressed="${on}" title="${on ? "Remove from your bookmarks" : "Save to your bookmarks"}">${on ? "★ Bookmarked" : "☆ Bookmark"}</button>`;
    }
    function paint(btn) {
      const on = has(Number(btn.dataset.bookmark));
      btn.setAttribute("aria-pressed", String(on));
      btn.classList.toggle("is-on", on);
      btn.textContent = on ? "★ Bookmarked" : "☆ Bookmark";
      btn.title = on ? "Remove from your bookmarks" : "Save to your bookmarks";
    }
    function updateCount() {
      const badge = $("#bookmark-count");
      badge.hidden = !list.length;
      badge.textContent = list.length ? String(list.length) : "";
      badge.setAttribute("aria-label", `${list.length} saved`);
    }
    function card(b) {
      const o = Sky.get(b.catnr);
      const saved = b.savedAt ? `saved ${esc(niceDate(b.savedAt))}` : "";
      if (!o) {
        return `<article class="card bm"><div class="bm__head"><h3 class="bm__name">${esc(displayName(b.name))}</h3><span class="bm__ids mono">#${b.catnr}</span></div>
          <p class="bm__meta">Not in the current active-satellite list: it may have re-entered or stopped being tracked as active. ${saved}</p>
          <div class="bm__actions"><button class="link-btn" type="button" data-bm-remove="${b.catnr}">Remove</button></div></article>`;
      }
      const meta = [o.type, o.owner ? ownerName(o.owner) : "", o.launch ? `launched ${niceDate(o.launch)}` : "", `orbit data ${niceDate(o.epoch)}`]
        .filter(Boolean).map(esc).join(" · ");
      const status = o.six
        ? (o.a5 ? `Six-digit: in TLE form it is <b class="mono pink">${o.a5}</b>, and it is missing from CelesTrak's TLE files.` : "Six-digit and above 339999: OMM only.")
        : "Five-digit: fits the old format, so every tool reads it.";
      return `<article class="card bm">
          <div class="bm__head"><span class="dot ${o.six ? "dot--six" : "dot--five"}"></span><h3 class="bm__name">${esc(displayName(o.name))}</h3>
            <span class="bm__ids mono">#${o.catnr}${o.a5 ? ` · ${o.a5}` : ""}</span></div>
          <p class="bm__meta">${meta}${saved ? ` · ${saved}` : ""}</p>
          <p class="bm__status">${status}</p>
          <div class="bm__actions">
            <button class="btn btn--light btn--small" type="button" data-bm-show="${o.catnr}">Show on the globe</button>
            ${objectTle(o) ? `<button class="link-btn" type="button" data-copy="tle" data-catnr="${o.catnr}">Copy TLE</button>` : ""}
            <button class="link-btn" type="button" data-copy="omm" data-catnr="${o.catnr}">Copy OMM</button>
            <button class="link-btn" type="button" data-bm-remove="${o.catnr}">Remove</button>
          </div>
        </article>`;
    }
    async function render() {
      const body = $("#bookmarks-body");
      await Sky.ready;
      const note = storageOk ? "" : '<p class="note">This browser blocks local storage, so bookmarks last only until you close the tab.</p>';
      if (!list.length) {
        body.innerHTML = `${note}<div class="card bm-empty">
            <p class="bm-empty__title">No saved satellites yet.</p>
            <p>Click any dot on the globe, or search for one, then press <b>☆ Bookmark</b> in its panel. Saved satellites get a thin ring on the globe.</p>
            <div class="bm__actions"><a class="btn btn--light btn--small" href="#top">Open the globe</a>
              <button class="link-btn" type="button" data-bm-show="${SIX}">Start with SARAMAGO (#100000) →</button></div>
          </div>`;
        return;
      }
      const six = list.filter((b) => b.catnr >= SIX).length;
      body.innerHTML = `${note}<div class="bm-bar">
          <p class="note">${num(list.length)} saved · ${num(six)} with six-digit numbers · newest first</p>
          <div class="bm__actions"><button class="link-btn" type="button" id="bm-copy-all">Copy all as OMM JSON</button>
            <button class="link-btn" type="button" id="bm-clear">Remove all</button></div>
        </div>
        <div class="bm-list">${list.map(card).join("")}</div>`;
      $("#bm-copy-all").addEventListener("click", async (e) => {
        const records = list.map((b) => Sky.get(b.catnr)).filter(Boolean).map((o) => Object.fromEntries(ommRecord(o)));
        flash(e.currentTarget, (await copyText(JSON.stringify(records, null, 2))) ? `Copied ${records.length}` : "Copy failed");
      });
      $("#bm-clear").addEventListener("click", () => {
        if (window.confirm(`Remove all ${list.length} bookmarks from this browser?`)) { list = []; changed(); }
      });
    }
    function init() {
      read();
      updateCount();
      document.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-bookmark]");
        if (btn) { const o = Sky.get(Number(btn.dataset.bookmark)); if (o) toggle(o); return; }
        const show = e.target.closest("[data-bm-show]");
        if (show) { Router.go("top"); Sky.ready.then(() => Sky.selectByNumber(Number(show.dataset.bmShow))); return; }
        const rm = e.target.closest("[data-bm-remove]");
        if (rm) remove(Number(rm.dataset.bmRemove));
      });
      // Another tab changed the bookmarks: follow it.
      window.addEventListener("storage", (e) => { if (e.key === KEY) { read(); updateCount(); $$("[data-bookmark]").forEach(paint); Sky.refresh(); render(); } });
      render();
    }
    return { init, buttonHtml, paint, numbers, has };
  })();

  // Copy buttons for TLE and OMM records, wherever they appear.
  function bindCopyButtons() {
    document.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-copy]");
      if (!btn) return;
      const o = Sky.get(Number(btn.dataset.catnr));
      const text = o ? (btn.dataset.copy === "tle" ? tleText(o) : ommText(o)) : null;
      if (!text) { flash(btn, "Not available"); return; }
      flash(btn, (await copyText(text)) ? "Copied ✓" : "Copy failed");
    });
  }

  // =====================================================================
  // The evidence
  // =====================================================================
  const versionKey = (v) => String(v).split(/[.\-+]/).map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
  function cmpVersion(a, b) {
    const x = versionKey(a), y = versionKey(b);
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
    return 0;
  }
  const VERDICT = { sees: ["Works", "good"], partial: ["Partly", "partial"], blind: ["Silently wrong", "bad"], harness_error: ["Harness error", "neutral"] };
  const CHECK = { pass: ["pass", "good"], raw_id: ["raw ID", "partial"], wrong_id: ["wrong ID", "bad"], bad_orbit: ["bad orbit", "bad"],
                  crash: ["crash", "error"], unsupported: ["unsupported", "neutral"], not_tested: ["not tested", "neutral"] };
  // "blind" covers three different failures; name the one that happened.
  function verdictLabel(verdict, alpha5) {
    if (verdict === "blind") {
      if (alpha5 === "crash") return ["Fails with an error", "error"];
      if (alpha5 === "unsupported") return ["Skips it, no error", "bad"];
    }
    return VERDICT[verdict] || [verdict, "neutral"];
  }
  const checkPill = (value) => pill(...(CHECK[value] || [value, "neutral"]));
  // Short, plain status for each scorecard state, and the colour it carries.
  const STATUS_LABEL = {
    fixed_before_headline: ["Latest release fixed before the headline", "good"], fixed_after_headline: ["Fixed after the headline", "good"],
    fixed: ["Fixed", "good"], partial: ["Partly fixed", "partial"], fix_pending: ["Fix waiting for review", "partial"],
    fix_merged: ["Fix merged, not released", "partial"], fix_released: ["Fix released, not yet tested", "partial"],
    not_started: ["Not started", "bad"], unknown: ["Not audited", "none"],
  };
  const okRuns = () => ((DATA.audit && DATA.audit.runs) || []).filter((r) => r.status === "ok");
  const runsOf = (lib) => okRuns().filter((r) => r.library === lib).sort((a, b) => cmpVersion(a.version, b.version));
  const scoreOf = (lib) => ((DATA.scorecard && DATA.scorecard.libraries) || []).find((l) => l.library === lib);

  function renderStats() {
    const c = DATA.census;
    $("#months-later").textContent = monthsLater();
    const el = $("#stats");
    if (!c) { missing(el, "catalog count", "python -m blindspot census"); return; }
    const satcat = (c.data_sources || {}).satcat;
    dataChip($("#chip-evidence"), { label: "CelesTrak data", iso: satcat ? satcat.fetched_at : c.generated_at, stale: !!(satcat && satcat.stale), href: "https://celestrak.org/satcat/", hrefText: "source" });
    const ratio = c.blind_in_orbit ? Math.round(c.tracked_in_orbit / c.blind_in_orbit) : null;
    const rec = c.active_reconciliation;
    let recText = "";
    if (rec) {
      const others = Object.entries(rec.active_by_type).filter(([t]) => t !== "Payload").map(([t, n]) => `${num(n)} as a ${t.toLowerCase()}`);
      recText = ` The catalog types ${num(rec.active_by_type.Payload || 0)} of those ${num(rec.active_six_digit)} as payloads${others.length ? ` and ${list(others)}` : ""}.`
        + (rec.active_payloads_docked ? ` ${plural(rec.active_payloads_docked, "payload is", "payloads are")} docked to a space station, so ${rec.active_payloads_docked === 1 ? "it doesn't" : "they don't"} count as separate objects in orbit; that's why the census counts ${num(rec.census_payloads)} six-digit payloads${rec.census_payloads_not_in_active_list ? `, including ${plural(rec.census_payloads_not_in_active_list, "that isn't", "that aren't")} in the active list` : ""}.` : "");
    }
    el.innerHTML = `<div class="stats">
        <div class="stat"><div class="stat__value pink" id="stat-count">${num(c.blind_in_orbit)}</div><div class="stat__label">objects in orbit already have six-digit numbers (${esc(niceDate(satcat ? satcat.fetched_at : c.generated_at))})</div></div>
        <div class="stat"><div class="stat__value">+${num(Math.round(c.assigned_per_week))}</div><div class="stat__label">new six-digit numbers every week</div></div>
        <div class="stat"><div class="stat__value">${num(daysSinceHeadline())}</div><div class="stat__label">days since number 100,000 made the news</div></div>
        <div class="stat"><div class="stat__value">${num(c.highest_catalog_number)}</div><div class="stat__label">highest catalog number so far</div></div>
      </div>
      <p class="stats-note">${ratio ? `About <strong>1 in ${num(ratio)}</strong> of the ${num(c.tracked_in_orbit)} tracked objects in orbit (${num(c.blind_share_pct, 2)}%), and every new one from now on. ` : ""}<strong>On the globe:</strong> CelesTrak's ${num(c.active_payloads_total)} active satellites, of which ${num(c.active_payloads_blind)} (${num(c.active_payloads_total ? (c.active_payloads_blind / c.active_payloads_total) * 100 : 0, 1)}%) have six-digit numbers.${recText} Source: ${link("https://celestrak.org/satcat/", "CelesTrak SATCAT")} and ${link("https://celestrak.org/NORAD/elements/", "GP data")}.</p>`;
    const statEl = $("#stat-count");
    if ("IntersectionObserver" in window && !REDUCED_MOTION) {
      statEl.textContent = "0";
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { countUp(statEl, c.blind_in_orbit); io.disconnect(); }
      }, { threshold: 0.5 });
      io.observe(statEl);
    }
  }

  // The "Which free tools can read it?" table: one row per tool, newest tested version.
  function toolRows() {
    const rows = [];
    const libs = (DATA.scorecard && DATA.scorecard.libraries) || [];
    const libKeys = libs.length ? libs.map((l) => l.library) : [...new Set(okRuns().map((r) => r.library))];
    libKeys.forEach((key) => {
      const runs = runsOf(key);
      const score = scoreOf(key);
      const name = (score && score.display_name) || (runs[0] && runs[0].display_name) || key;
      const manual = key === "gpredict" ? gpredictManual() : null;
      rows.push({ key, name, runs, score, manual });
    });
    DATA.manual.forEach((m) => {
      if (/gpredict/i.test(m.tool) && libKeys.includes("gpredict")) return;
      if (rows.some((r) => r.manual === m)) return;
      rows.push({ key: m.tool, name: m.tool, runs: [], score: null, manual: m });
    });
    return rows;
  }
  function readCell(row) {
    const latest = row.runs[row.runs.length - 1];
    if (latest) {
      const r = latest.result;
      let main;
      if (r.alpha5 === "pass") main = st("good", "Yes");
      else if (r.alpha5 === "raw_id") main = st("partial", "Only as text “A0000”");
      else if (r.alpha5 === "wrong_id") main = st("bad", `Silently wrong (#${esc(r.alpha5_satnum_seen)})`);
      else if (r.alpha5 === "crash") main = st("error", "Shows an error");
      else main = st("none", "No");
      const silent = row.runs.filter((x) => x.result.silent_failure).map((x) => x.version);
      const firstPass = row.runs.find((x) => x.result.alpha5 === "pass");
      const sub = [];
      if (firstPass && firstPass !== row.runs[0]) sub.push(`<span class="sub-line">since ${esc(firstPass.version)}${row.score && row.score.first_passing_release_date ? ` (${esc(monthYear(row.score.first_passing_release_date))})` : ""}</span>`);
      if (silent.length) sub.push(`<span class="sub-line pink">${esc(list(silent))}: silently wrong</span>`);
      return main + sub.join("");
    }
    if (row.manual) return manualCell(row.manual.alpha5) + `<span class="sub-line">tested by hand, ${esc(row.manual.version)}</span>`;
    return `${st("none", "Not tested yet")}<span class="sub-line">desktop app: needs a hand test</span>`;
  }
  function manualCell(value) {
    return { pass: st("good", "Yes"), raw_id: st("partial", "Only as text"), wrong_id: st("bad", "Silently wrong"), bad_orbit: st("bad", "Wrong orbit"),
             crash: st("error", "Shows an error"), unsupported: st("bad", "No: skipped without an error"), not_tested: st("none", "Not tested yet") }[value] || st("none", esc(value));
  }
  function ommCell(row) {
    const latest = row.runs[row.runs.length - 1];
    if (latest) {
      if (latest.result.omm === "pass") {
        const first = row.runs.find((x) => x.result.omm === "pass");
        return st("good", "Yes") + (first && first !== row.runs[0] ? `<span class="sub-line">since ${esc(first.version)}</span>` : "");
      }
      return latest.result.omm === "unsupported" ? st("none", "No") : st("bad", "Wrong result");
    }
    if (row.manual) return manualCell(row.manual.omm);
    return st("none", "Not tested yet");
  }
  function staleCell(row) {
    const latest = row.runs[row.runs.length - 1];
    if (latest) return latest.result.stale_warning ? st("good", "Yes") : st("bad", "No warning");
    if (row.manual && row.manual.stale_warning !== null && row.manual.stale_warning !== undefined) return row.manual.stale_warning ? st("good", "Yes") : st("bad", "No warning");
    return st("none", "Not tested yet");
  }
  function fixedCell(row) {
    if (!row.score) return row.manual ? st("none", "Not tracked") : st("none", "Not audited");
    const [label, kind] = STATUS_LABEL[row.score.status] || [row.score.status, "none"];
    return st(kind, esc(label));
  }
  function renderTools() {
    const el = $("#tools-table");
    if (!DATA.audit && !DATA.scorecard) { missing(el, "audit", "python -m blindspot audit"); return; }
    const rows = toolRows();
    const html = rows.map((row) => {
      const latest = row.runs[row.runs.length - 1];
      return `<tr><td>${esc(row.name)}${latest ? `<span class="sub-line">newest tested: ${esc(latest.version)}</span>` : ""}</td>
        <td>${readCell(row)}</td><td>${ommCell(row)}</td><td>${staleCell(row)}</td><td>${fixedCell(row)}</td></tr>`;
    }).join("");
    el.innerHTML = `<p class="scroll-hint">Swipe sideways to see every column →</p>
      <div class="table-wrap"><table class="tools">
        <thead><tr><th>Tool</th><th>Can it read the number?</th><th>Does it use the new format?</th><th>Does it warn if data is old?</th><th>Fixed yet?</th></tr></thead>
        <tbody>${html}</tbody></table></div>
      <div class="tools-legend">${st("good", "Works")}${st("partial", "Partly")}${st("error", "Shows an error")}${st("bad", "Silently wrong or skipped")}${st("none", "Not tested")}
        <span class="note">Every tested version is in the full matrix below.</span></div>`;
    watchScroll(el);

    const libs = (DATA.scorecard && DATA.scorecard.libraries) || [];
    if (libs.length) {
      const has = (keys) => libs.filter((l) => keys.includes(l.status)).length;
      const fixed = has(["fixed_before_headline", "fixed_after_headline", "fixed"]);
      const partly = has(["partial"]);
      const waiting = has(["fix_merged", "fix_pending", "fix_released"]);
      const notStarted = has(["not_started"]);
      const parts = [`<span class="teal">${fixed} of ${libs.length} tools fixed</span>`];
      if (partly) parts.push(`<span class="lav">${partly} partly fixed</span>`);
      if (waiting) parts.push(`<span class="lav">${waiting} with a fix waiting</span>`);
      if (notStarted) parts.push(`<span class="pink">${notStarted} not started</span>`);
      $("#tools-summary").innerHTML = `${num(daysSinceHeadline())} days later: ${list(parts)}.`;
    }
  }
  // Show a fade and "swipe" hint only while a table is wider than its box.
  // One shared listener updates every watched table; tables removed by a re-render drop out.
  const scrollWraps = new Set();
  function updateWrap(wrap) {
    const wide = wrap.scrollWidth > wrap.clientWidth + 2;
    wrap.classList.toggle("has-more", wide && wrap.scrollLeft + wrap.clientWidth < wrap.scrollWidth - 2);
    const hint = wrap.previousElementSibling;
    if (hint && hint.classList.contains("scroll-hint")) hint.style.visibility = wide ? "visible" : "hidden";
  }
  function updateAllWraps() {
    scrollWraps.forEach((wrap) => { if (wrap.isConnected) updateWrap(wrap); else scrollWraps.delete(wrap); });
  }
  window.addEventListener("resize", updateAllWraps);
  window.addEventListener("blindspot:view", updateAllWraps);
  function watchScroll(root) {
    $$(".table-wrap", root).forEach((wrap) => {
      if (!scrollWraps.has(wrap)) {
        scrollWraps.add(wrap);
        wrap.addEventListener("scroll", () => updateWrap(wrap), { passive: true });
      }
      updateWrap(wrap);
    });
  }

  function renderAudit() {
    const el = $("#audit-body");
    const a = DATA.audit;
    if (!a) { el.innerHTML = ""; return; }
    const ok = okRuns();
    const target = a.target || {};
    const silent = ok.filter((r) => r.result.silent_failure).sort((x, y) => cmpVersion(x.version, y.version));
    const fixed = silent.length ? runsOf(silent[0].library).find((r) => r.result.alpha5 === "pass") : null;
    const fixedScore = fixed ? scoreOf(fixed.library) : null;
    const fixedDate = fixedScore && fixedScore.first_passing_tested_version === fixed.version ? fixedScore.first_passing_release_date : null;
    const warn = ok.filter((r) => r.result.stale_warning).length;

    const callout = silent.length && fixed ? `
      <div class="card callout">
        <h3 class="callout__title">No error. <span>Wrong satellite.</span></h3>
        <p class="note" style="margin:0">The same TLE for #${esc(target.catalog_number)} (${esc(displayName(target.name))}), loaded by two versions of the same library:</p>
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
            <span class="note">Decodes Alpha-5. Released ${esc(fixed.version)}${fixedDate ? ` (${esc(monthYear(fixedDate))})` : ""}; older versions are still installable.</span>
          </div>
        </div>
        <p class="stale-line"><b>${warn} of ${ok.length}</b> tested versions warn about 30-day-old orbit data${warn === 0 ? ": none of them tell you the prediction may be kilometres off" : ""}.</p>
      </div>` : "";

    const groups = new Map();
    (a.runs || []).forEach((run) => { if (!groups.has(run.display_name)) groups.set(run.display_name, []); groups.get(run.display_name).push(run); });
    const rows = [...groups.entries()].map(([name, runs]) => `<tr class="group-row"><td colspan="5">${esc(name)}${runs[0].library === "skyfield" ? ' <span class="note">· reads TLEs through python-sgp4; each version tested with the sgp4 of its time</span>' : ""}</td></tr>`
      + runs.map((run) => {
        if (run.status !== "ok") return `<tr><td class="mono">${esc(run.version)}</td><td>${pill(run.status.replace("_", " "), "neutral")}</td><td colspan="3" class="note">${esc(run.error || "")}</td></tr>`;
        const r = run.result;
        const sgp4 = run.library === "skyfield" && run.versions ? run.versions.sgp4 : null;
        return `<tr><td class="mono">${esc(run.version)}${sgp4 ? `<span class="sub-line">with sgp4 ${esc(sgp4)}</span>` : ""}</td>
          <td>${pill(...verdictLabel(r.verdict, r.alpha5))}</td>
          <td>${checkPill(r.alpha5)}${r.alpha5 === "wrong_id" ? `<span class="sub-line pink">reported #${esc(r.alpha5_satnum_seen)}</span>` : ""}</td>
          <td>${checkPill(r.omm)}</td><td>${esc(r.summary)}</td></tr>`;
      }).join("")).join("");

    el.innerHTML = `${callout}
      <details class="matrix" id="matrix">
        <summary>All ${ok.length} tested versions, side by side</summary>
        <p class="scroll-hint">Swipe sideways to see every column →</p>
        <div class="table-wrap"><table><thead><tr><th>Version</th><th>Verdict</th><th>Alpha-5 TLE</th><th>OMM JSON</th><th>What it means</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="matrix-notes">“Raw ID” means the orbit is right but the catalog number stays as text, such as “A0000”, so lookups by number fail. “Wrong ID” means it loaded without any error but reported a different satellite number. “Partly” means it reads the satellite from OMM but not from an Alpha-5 TLE.
          Test object: ${esc(displayName(target.name))} #${esc(target.catalog_number)}, data from ${esc(utc(target.epoch))}; control ${esc(displayName((a.control || {}).name))} #${esc((a.control || {}).catalog_number)}. Run on Python ${esc((a.environment || {}).python)}${(a.environment || {}).node ? `, Node ${esc(a.environment.node)}` : ""}, ${esc(niceDate(a.generated_at))}.</p>
      </details>`;
    $("#matrix").addEventListener("toggle", () => watchScroll(el));
  }

  function evidenceLink(m) {
    if (!m || !m.evidence_url) return "";
    return ` <a class="evidence-link" href="${esc(m.evidence_url)}" target="_blank" rel="noopener">See the evidence →</a>`;
  }
  const MANUAL_OUTCOME = {
    pass: "it read the satellite correctly", raw_id: "it kept the catalog number as text", wrong_id: "it showed a different satellite number, with no error",
    bad_orbit: "the orbit came out wrong", crash: "it showed an error", unsupported: "it skipped the satellite without showing any error", not_tested: "the result wasn't recorded",
  };
  // brief: one sentence and the evidence link. The full notes (steps and the ISS control) are shown once,
  // on Gpredict's library card and in the hand-tested table.
  function gpredictText({ brief = false } = {}) {
    const m = gpredictManual();
    if (m) return `Hand-tested Gpredict ${esc(m.version)} with SARAMAGO's TLE: ${esc(MANUAL_OUTCOME[m.alpha5] || m.alpha5)}.${m.notes && !brief ? ` ${esc(m.notes)}` : ""}${evidenceLink(m)}`;
    return LIVE && CAN_ACT
      ? "Not hand-tested yet. Import SARAMAGO's TLE (shown above) into Gpredict 2.7, take a screenshot, then record it with <code>python -m blindspot record-manual --tool Gpredict --version 2.7 --alpha5 &lt;result&gt; --evidence-file shot.png</code>."
      : "Not hand-tested yet.";
  }

  function renderGoneWrong() {
    const el = $("#gone-wrong");
    const silent = okRuns().filter((r) => r.result.silent_failure);
    const items = [];
    if (silent.length) {
      items.push(["Our audit", DATA.audit.generated_at, `${esc(list(silent.map((r) => `${r.display_name} ${r.version}`)))} load SARAMAGO's TLE without an error and report it as satellite #${esc(silent[0].result.alpha5_satnum_seen)}.`, "#matrix", "See the test"]);
    }
    items.push(["SatNOGS DB release notes", "2026-11-18", "The volunteer network's database had to hand out placeholder catalog numbers to tools that can't read Alpha-5, then switched from TLE to OMM.", SOURCES.satnogsDb, "Read the release notes"]);
    items.push(["Gpredict pull request #446", "2026-11-14", "The desktop tracker many radio amateurs use couldn't parse Alpha-5 numbers. The fix was merged two weeks after its latest release.", SOURCES.gpredict446, "Read the pull request"]);
    items.push(["Jonathan's Space Report No. 858", "2026-08-01", "“TLE format expired (sort of)”: the catalog's best-known chronicler advised readers to move to the JSON format.", SOURCES.jsr, "Read the report"]);
    el.innerHTML = items.map(([src, date, text, href, label]) => `<article class="gone">
        <p class="eyebrow">${esc(src)} · ${esc(niceDate(date))}</p><p>${text}</p>
        <a href="${esc(href)}"${href.startsWith("#") ? "" : ' target="_blank" rel="noopener"'}>${esc(label)} →</a></article>`).join("");
    balance(el, 2);
  }

  function pinTotal(pinscan) { return pinscan ? pinscan.targets.reduce((sum, t) => sum + (t.repositories_pinned_below || 0), 0) : null; }

  function renderUnsolved() {
    const ok = okRuns();
    const silent = ok.filter((r) => r.result.silent_failure);
    const raw = ok.filter((r) => r.result.alpha5 === "raw_id");
    const warn = ok.filter((r) => r.result.stale_warning).length;
    const gpredict = scoreOf("gpredict");
    const census = DATA.census;
    const sgpPins = DATA.pinscan && DATA.pinscan.targets.find((t) => t.library === "sgp4");
    const items = [];
    if (silent.length) {
      items.push(["bad", silent.length === 1 ? "1 version" : `${silent.length} versions`, "Silent wrong answers, still installable",
        `${esc(list(silent.map((r) => `${r.display_name} ${r.version}`)))} report six-digit satellites as #${esc(silent[0].result.alpha5_satnum_seen)} with no error. PyPI still serves them.
         ${sgpPins ? `<strong>${num(sgpPins.repositories_pinned_below)} public projects</strong> pin python-sgp4 before ${esc(sgpPins.first_good_version)}.` : ""}`]);
    }
    if (raw.length) {
      items.push(["partial", `${raw.length} of ${raw.length} versions`, "satellite.js still returns “A0000”",
        `Every satellite.js version we tested (${esc(raw.map((r) => r.version).join(", "))}) hands back the catalog number as text. Code that looks satellites up by number misses them unless it calls the new helper.`]);
    }
    if (ok.length) {
      items.push(["partial", `${warn} of ${ok.length}`, "No warning about stale data",
        `None of the tested versions tell you the orbit data is 30 days old, when predictions can be tens of kilometres off. <a href="#dish">See what that does to an antenna →</a>`]);
    }
    if (gpredict && ["fix_merged", "fix_pending", "not_started"].includes(gpredict.status)) {
      const merged = gpredict.fix_pr ? `It merged its fix (${link(gpredict.fix_pr.url, `PR #${gpredict.fix_pr.number}`)}) on ${esc(niceDate(gpredict.fix_pr.merged_at))}, but ${gpredict.fix_released_in ? `only release ${esc(gpredict.fix_released_in)} has it` : "no release includes it yet"}.` : "It has no merged fix we could find.";
      items.push(["bad", gpredict.status === "fix_merged" ? "Unreleased" : STATUS_LABEL[gpredict.status][0], "Desktop trackers lag behind",
        `Gpredict is used by many radio amateurs. ${merged} ${gpredictText({ brief: true })}`]);
    }
    items.push(["bad", census ? num(census.blind_in_orbit) : "All", "CelesTrak's TLE files leave them out",
      `CelesTrak publishes six-digit objects only as ${term("omm")} (JSON, XML, CSV, KVN), never as TLE (${link(SOURCES.celestrakFormats, "their docs")}). Software that reads only those TLE files sees none of them, however up to date its parser is.`]);
    const el = $("#unsolved-body");
    el.innerHTML = items.map(([kind, stat, title, text]) => `
      <article class="card unsolved__item${kind === "partial" ? " unsolved__item--partial" : ""}">
        <div class="unsolved__stat">${stat}</div><h4>${esc(title)}</h4><p>${text}</p></article>`).join("");
    balance(el);
  }

  function renderWhy() {
    const pinscan = DATA.pinscan;
    const pins = pinTotal(pinscan);
    let pinFact;
    if (pinscan) {
      const small = pins < 10;
      pinFact = `<div class="fact__n">${num(pins)}</div>
        <p>public GitHub projects pin ${esc(list(pinscan.targets.map((t) => `${t.display_name} before ${t.first_good_version}`)))}: versions that misread or can't load six-digit satellites.</p>
        ${small ? `<p>${pins === 0 ? "None turned up" : "Only a few turned up"} where code search can see. The risk is that those versions fail silently: they report every new satellite as #0 without an error, and private code and lock files aren't searchable.</p>` : ""}
        <p class="src">GitHub code search, ${esc(niceDate(pinscan.generated_at))}. A lower bound: search is approximate and capped.</p>`;
    } else {
      pinFact = `<div class="fact__n fact__n--muted">Not measured yet</div>
        <p>How many public projects still pin a version that misreads six-digit satellites? The pin scan counts them with GitHub code search.</p>
        <p>What we do know: those versions fail silently, reporting every new satellite as #0 without an error.</p>
        <p class="src">${LIVE ? "Needs a GitHub token: set GITHUB_TOKEN, then use “Scan GitHub for old pins” below." : "Not included in this snapshot."}</p>`;
    }
    const el = $("#why-facts");
    el.innerHTML = `
      <article class="card fact">
        <div class="fact__n">18%</div>
        <p>of 178 CubeSats in Langer's failure database were <strong>dead on arrival</strong>: they never made contact after deployment. A team's first passes are spent finding its satellite, so that's when correct tracking data matters most.</p>
        <p class="src">${link(SOURCES.spaceReview, "The Space Review, 2016")}, on CubeSats launched up to mid-2014. Most of those failures were not caused by software.</p>
      </article>
      <article class="card fact">
        <div class="fact__n">313</div>
        <p><strong>SatNOGS volunteer ground stations</strong> were online, scheduling passes from public orbit data.</p>
        <p class="src">${link(SOURCES.satnogsStations, "network.satnogs.org")} station API, counted 12 Dec 2026.</p>
      </article>
      <article class="card fact">${pinFact}</article>`;
    balance(el);
    renderReach();
  }

  // "Here's the maths": downloads -> pinned projects -> objects they miss -> people (not countable).
  // Every step is a measured figure with its source; the chain stops where measurement stops.
  function renderReach() {
    const el = $("#reach");
    const pinscan = DATA.pinscan, score = DATA.scorecard, census = DATA.census;
    if (!pinscan || !score || !census) { el.hidden = true; return; }
    const libs = pinscan.targets.map((t) => ({ t, lib: (score.libraries || []).find((l) => l.library === t.library) }))
      .filter(({ lib }) => lib && lib.reach && Number.isFinite(lib.reach.downloads_last_week));
    if (libs.length !== pinscan.targets.length) { el.hidden = true; return; }
    const downloads = libs.reduce((sum, { lib }) => sum + lib.reach.downloads_last_week, 0);
    const pins = pinTotal(pinscan);
    const sources = [...new Set(libs.map(({ lib }) => lib.reach.downloads_source).filter(Boolean))];
    el.hidden = false;
    el.innerHTML = `<h3 class="h3">Here's the maths</h3>
      <p class="sub__lede">How far the problem reaches, one measured step at a time.</p>
      <ol class="reach">
        <li class="card"><div class="fact__n">${num(downloads)}</div>
          <p>downloads last week of ${esc(list(libs.map(({ lib, t }) => `${t.display_name} (${num(lib.reach.downloads_last_week)})`)))}, the libraries whose old versions misread six-digit satellites.</p>
          <p class="src">${esc(list(sources))}, checked ${esc(niceDate(score.generated_at))}. Downloads include CI runs and mirrors, so they aren't people.</p></li>
        <li class="card"><div class="fact__n">${num(pins)}</div>
          <p>public GitHub projects still pin a version from before the fix (${esc(list(pinscan.targets.map((t) => `${num(t.repositories_pinned_below)} ${t.display_name}`)))}).</p>
          <p class="src">GitHub code search, ${esc(niceDate(pinscan.generated_at))}. A lower bound: private code and lock files are invisible.</p></li>
        <li class="card"><div class="fact__n">${num(census.blind_in_orbit)}</div>
          <p>objects in orbit those versions misread or can't load, and about ${num(Math.round(census.assigned_per_week))} more every week.</p>
          <p class="src">${link("https://celestrak.org/satcat/", "CelesTrak SATCAT")}, ${esc(niceDate((census.data_sources && census.data_sources.satcat && census.data_sources.satcat.fetched_at) || census.as_of_date))}.</p></li>
        <li class="card reach__end"><div class="fact__n fact__n--muted">Not counted</div>
          <p>how many people run those projects. We stop the chain here rather than guess: every pinned project is a place where a six-digit satellite comes out wrong or missing, with no error.</p></li>
      </ol>`;
  }

  function renderPinscan() {
    const el = $("#pinscan-body");
    const pinscan = DATA.pinscan;
    if (!pinscan) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<h3 class="h3">Projects still pinned to old versions</h3>
      <p class="sub__lede">${esc(pinscan.method)} Scanned ${esc(niceDate(pinscan.generated_at))}.</p>
      <div id="pin-cards">${pinscan.targets.map((t) => `<article class="card pin-card"><h4 class="h3">${esc(t.display_name)} before ${esc(t.first_good_version)}</h4>
        <div class="fact__n">${num(t.repositories_pinned_below)}</div>
        <p class="note">public repositories, in ${num(t.files_scanned)} of about ${num(t.files_reported_by_github)} matching files. ${esc(t.consequence)}.</p>
        ${t.examples.length ? `<ul class="related">${t.examples.slice(0, 6).map((ex) => `<li>${link(ex.url, ex.repo)} <span class="mono note">${esc(ex.pinned)}</span></li>`).join("")}</ul>` : ""}
      </article>`).join("")}</div>`;
    balance($("#pin-cards"), 2);
  }

  function renderScorecard() {
    const el = $("#scorecard-body");
    const s = DATA.scorecard;
    if (!s) { missing(el, "scorecard", "python -m blindspot scorecard"); return; }
    el.innerHTML = `<p class="score-summary">Releases and GitHub checked ${esc(niceDate(s.generated_at))}.</p><div id="score-grid">${(s.libraries || []).map((lib) => {
      const [label, kind] = STATUS_LABEL[lib.status] || [lib.status, "none"];
      const reach = lib.reach || {};
      const related = (lib.related_work || []).slice(0, 5);
      const latestOk = lib.latest_tested_verdict === "sees";
      const latest = lib.latest_release ? `<div class="latest"><span>Latest release <span class="mono">${esc(lib.latest_release)}</span>${lib.latest_release_date ? ` · ${esc(niceDate(lib.latest_release_date))}` : ""}</span>
        ${lib.latest_tested_version ? (latestOk ? st("good", "newest tested works") : st("partial", `newest tested: ${(VERDICT[lib.latest_tested_verdict] || [lib.latest_tested_verdict])[0].toLowerCase()}`))
          : lib.library === "gpredict" && gpredictManual() ? (gpredictManual().alpha5 === "pass" ? st("good", "hand test: reads it")
            : st("bad", `hand test: ${{ raw_id: "raw ID", wrong_id: "wrong ID", bad_orbit: "bad orbit", crash: "shows an error", unsupported: "skips it", not_tested: "not recorded" }[gpredictManual().alpha5] || esc(gpredictManual().alpha5)}`))
          : st("none", "not tested")}</div>` : "";
      const errors = (lib.errors || []).map((e) => (typeof e === "string" ? { message: e, detail: e } : e));
      const manual = lib.library === "gpredict" ? `<p class="note" style="margin:0">${gpredictText()}</p>` : "";
      return `<article class="card score-card"><h4>${esc(lib.display_name)}</h4>${st(kind, esc(label))}
        <p class="note" style="margin:0">${esc(lib.notes)}</p>
        ${latest}${manual}
        <dl class="kv">
          ${lib.first_passing_tested_version ? `<dt>Reads six-digit numbers since</dt><dd>${esc(lib.first_passing_tested_version)} (tested) · ${esc(niceDate(lib.first_passing_release_date))}</dd>` : ""}
          ${lib.first_omm_tested_version && lib.status === "partial" ? `<dt>Reads OMM since</dt><dd>${esc(lib.first_omm_tested_version)} · ${esc(niceDate(lib.first_omm_release_date))}</dd>` : ""}
          ${lib.silent_failure_versions && lib.silent_failure_versions.length ? `<dt>Silent failures in</dt><dd>${esc(lib.silent_failure_versions.join(", "))}</dd>` : ""}
          ${lib.raw_id_versions && lib.raw_id_versions.length ? `<dt>Raw “A0000” IDs in</dt><dd>${esc(lib.raw_id_versions.join(", "))}</dd>` : ""}
          ${lib.inherits ? `<dt>Parses TLEs with</dt><dd>${esc(lib.inherits)}${Object.keys(lib.paired_versions || {}).length ? ` (${esc(Object.entries(lib.paired_versions).map(([v, p]) => `${v} → sgp4 ${p.sgp4}`).join(", "))})` : ""}</dd>` : ""}
          ${lib.fix_pr ? `<dt>Fix merged</dt><dd>${link(lib.fix_pr.url, `#${lib.fix_pr.number}`)} · ${esc(niceDate(lib.fix_pr.merged_at))}</dd>
            <dt>First release with it</dt><dd>${lib.fix_released_in ? `${esc(lib.fix_released_in)} · ${esc(niceDate(lib.fix_release_date))}` : "none yet"}</dd>` : ""}
          <dt>Versions tested</dt><dd>${esc((lib.tested_versions || []).join(", ") || "none")}</dd>
          <dt>Downloads last week</dt><dd>${reach.downloads_last_week !== undefined && reach.downloads_last_week !== null ? num(reach.downloads_last_week) : `unavailable <span class="note">(${esc(reach.downloads_error || "no download statistics for a desktop app")})</span>`}</dd>
          <dt>GitHub stars</dt><dd>${reach.stars !== undefined && reach.stars !== null ? num(reach.stars) : `unavailable <span class="note">(${esc(reach.github_error || "GitHub didn't answer")})</span>`}</dd>
        </dl>
        <div><p class="eyebrow">Related issues and pull requests</p>
          ${related.length ? `<ul class="related">${related.map((r) => `<li>${pill(r.state, r.state === "merged" ? "good" : r.state === "open" ? "partial" : "neutral")}
            ${link(r.url, `${r.kind.toUpperCase()} #${r.number}`)} ${esc(r.title)}${r.match === "possible" ? ' <span class="possible">possibly related (mentions OMM)</span>' : ""}</li>`).join("")}</ul>`
            : '<p class="note">None found about catalog numbers or Alpha-5.</p>'}
        </div>
        ${errors.map((e) => `<p class="warn-text" title="${esc(e.detail || "")}">${esc(e.message)}</p>`).join("")}
        <p class="note" style="margin:0">${link(`https://github.com/${lib.repo}`, lib.repo)}</p>
      </article>`;
    }).join("")}</div>
    <p class="note">“Reads since” is the earliest <em>tested</em> version that passed. Matches that only mention OMM are shown as possibly related and don't count as work on the fix.</p>`;
    balance($("#score-grid"), 2);
  }

  function renderTimeline() {
    const gp = gpredictManual();
    const items = [
      ["tl--start", "11 Jul 2026", `<strong>SARAMAGO is catalogued as #100000.</strong> Space-Track tells users to check their TLE parsers and API queries. ${link(SOURCES.amsat, "AMSAT-SM")}`],
      ["", "July 2026", `<strong>The AMSAT News Service bulletin</strong> warns that tools assuming five digits need updating; AMSAT-SM reposts it on 20 July. ${link(SOURCES.amsat, "Source")}`],
      ["", "1 Aug 2026", `<strong>Jonathan's Space Report No. 858:</strong> “TLE format expired (sort of)”, with advice to move to the JSON format. ${link(SOURCES.jsr, "JSR 858")}`],
      ["", "22 Sep 2026", `<strong>gpconf</strong>, an independent parser test kit, is announced on the Libre Space forum; its author reports findings to eight libraries. ${link(SOURCES.gpconfForum, "Forum post")}`],
      ["", "28 Sep 2026", `<strong>satellite.js</strong> merges a helper to decode Alpha-5 IDs (${link(SOURCES.satjs187, "PR #187")}). Apps have to call it; the catalog number is still returned as text.`],
      ["", "14 Nov 2026", `<strong>Gpredict merges its Alpha-5 fix</strong> (${link(SOURCES.gpredict446, "PR #446")}), two weeks after the 2.7 release.${gp ? ` ${gpredictText({ brief: true })}` : ""}`],
      ["", "18 Nov 2026", `<strong>SatNOGS DB switches to OMM</strong> and stops storing TLEs. ${link(SOURCES.satnogsDb, "Release notes")}`],
      ["tl--now", `Today · day ${daysSinceHeadline()}`, `<strong>Still unsolved:</strong> old library versions that report the wrong satellite are still installable, satellite.js still hands back “A0000”, and no tested version warns about stale data${DATA.census ? `. ${num(DATA.census.blind_in_orbit)} objects in orbit now have six-digit numbers` : ""}.`],
    ];
    $("#timeline").innerHTML = items.map(([cls, date, text]) => `<li class="tl ${cls}"><div class="tl__date">${esc(date)}</div><p class="tl__text">${text}</p></li>`).join("");
  }

  const OTHERS = [
    { name: "gpconf", sub: "Independent test kit, 2026", href: SOURCES.gpconf, featured: true,
      covers: "A conformance corpus for parsers (21 cases: Alpha-5, six- and nine-digit IDs, OMM in four formats), a live tracker, and findings reported to eight libraries. Its site listed 38 findings, 24 fixed, on 12 Dec 2026.",
      open: "It tests each parser in depth at one pinned version. If you maintain a parser, use gpconf; Blindspot is for the people downstream." },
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
        <div class="other__col"><h5>What it covers</h5><p>${esc(o.covers)}</p></div>
        <div class="other__col"><h5>What it leaves open</h5><p>${esc(o.open)}</p></div>
      </div>`).join("")
      + '<p class="search-note">Searches we ran: each library\'s GitHub issues and pull requests for “alpha5”, “six-digit” and “OMM”; npm for “alpha5”; the Libre Space and AMSAT forums; and web searches for “catalog number 100000 TLE” and “six-digit NORAD TLE parser”.</p>';
  }

  function renderCensusBody() {
    const el = $("#census-body");
    const c = DATA.census;
    if (!c) { el.innerHTML = ""; return; }
    const types = Object.entries(c.blind_by_type || {});
    const maxType = Math.max(1, ...types.map(([, n]) => n));
    const newest = c.newest_blind_objects || [];
    el.innerHTML = `<h3 class="h3">The newest six-digit objects</h3>
      <div class="grid-2 grid-2--wide">
        <div class="card">
          ${newest.length ? `<p class="scroll-hint">Swipe sideways to see every column →</p><div class="table-wrap"><table>
            <thead><tr><th class="num">Catalog #</th><th>Name</th><th>${term("cospar")}</th><th>Type</th><th>Launched</th><th>Owner</th></tr></thead>
            <tbody>${newest.map((o) => `<tr class="is-clickable" tabindex="0" data-obj="${esc(o.catalog_number)}"><td class="num">${esc(o.catalog_number)}</td>
              <td>${esc(displayName(o.name))}</td><td class="mono">${esc(o.object_id)}</td><td>${esc(o.type)}</td><td>${esc(o.launch_date)}</td><td>${ownerHtml(o.owner)}</td></tr>`).join("")}
            </tbody></table></div><p class="note">Click a row for its TLE, OMM and how each library reads it.</p>` : '<p class="note">None yet.</p>'}
        </div>
        <div class="card"><p class="eyebrow" id="types-title">What has six-digit numbers</p><div class="bars" role="list" aria-labelledby="types-title">
          ${types.map(([label, n]) => `<div class="bar" role="listitem"><span>${esc(label)}</span><span class="bar__track" aria-hidden="true"><span class="bar__fill" style="width:${(n / maxType) * 100}%"></span></span><span class="bar__n">${num(n)}</span></div>`).join("")}
          </div><p class="note">Objects in orbit, from CelesTrak SATCAT.${c.blind_analyst_range ? ` Includes ${num(c.blind_analyst_range)} analyst objects (270000+).` : ""}</p></div>
      </div>`;
    watchScroll(el);
    $$("[data-obj]", el).forEach((tr) => {
      const open = () => Drawer.open(Number(tr.dataset.obj), newest.find((o) => String(o.catalog_number) === tr.dataset.obj));
      tr.addEventListener("click", (e) => { if (!e.target.closest("abbr, a")) open(); });
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });
  }

  function renderManual() {
    const el = $("#manual-body");
    const entries = DATA.manual;
    const options = Object.keys(CHECK).map((k) => `<option value="${k}">${esc(CHECK[k][0])}</option>`).join("");
    const table = entries.length ? `<div class="table-wrap"><table><thead><tr><th>Tool</th><th>Version</th><th>Verdict</th>
      <th>Alpha-5</th><th>OMM</th><th>Stale warning</th><th>Evidence</th>${CAN_ACT ? "<th></th>" : ""}</tr></thead><tbody>
      ${entries.map((m) => `<tr><td>${esc(m.tool)}</td><td class="mono">${esc(m.version)}</td><td>${pill(...verdictLabel(m.verdict, m.alpha5))}</td>
        <td>${checkPill(m.alpha5)}</td><td>${checkPill(m.omm)}</td>
        <td>${m.stale_warning === null || m.stale_warning === undefined ? pill("unknown", "neutral") : m.stale_warning ? pill("warns", "good") : pill("silent", "bad")}</td>
        <td>${m.evidence_url ? `<a href="${esc(m.evidence_url)}" target="_blank" rel="noopener">${/\.(png|jpe?g|webp|gif)$/i.test(m.evidence_url) ? "screenshot" : "link"}</a>` : "—"}${m.notes ? `<span class="sub-line">${esc(m.notes)}</span>` : ""}</td>
        ${CAN_ACT ? `<td><button class="btn btn--small" data-del-tool="${esc(m.tool)}" data-del-version="${esc(m.version)}">Remove</button></td>` : ""}</tr>`).join("")}
      </tbody></table></div>` : `<p class="note" style="margin:0">No hand-tested tools recorded yet. Desktop apps such as Gpredict can't be probed automatically: import the TLE above, then record what happened${CAN_ACT ? " here, or with <code>python -m blindspot record-manual … --evidence-file shot.png</code> to attach a screenshot" : ""}.</p>`;
    el.innerHTML = `<details class="matrix"${entries.length ? " open" : ""}><summary>Hand-tested tools (${entries.length})</summary><div class="card">${table}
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
      </form>` : ""}</div></details>`;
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
        DATA.manual = await loadManual();
        renderEvidence();
      } catch (err) { errorEl.textContent = err.message; button.disabled = false; }
    });
    $$("[data-del-tool]", el).forEach((btn) => btn.addEventListener("click", async () => {
      try {
        await api(`/api/manual?tool=${encodeURIComponent(btn.dataset.delTool)}&version=${encodeURIComponent(btn.dataset.delVersion)}`, { method: "DELETE" });
        DATA.manual = await loadManual();
        renderEvidence();
      } catch (err) { $("#manual-error").textContent = err.message; }
    }));
  }

  function firstInvalidInput(form) {
    let first = null;
    $$("input", form).forEach((input) => {
      const valid = input.checkValidity();
      input.setAttribute("aria-invalid", String(!valid));
      if (!valid && !first) first = input;
    });
    return first;
  }
  const fieldName = (input) => {
    const label = input.closest("label") || (input.id && $(`label[for="${input.id}"]`));
    return label ? label.textContent.trim().replace(/\s+°?$/, "") : input.name;
  };

  function renderEvidence() {
    const steps = [renderStats, renderTools, renderAudit, renderManual, renderGoneWrong, renderUnsolved, renderWhy, renderPinscan, renderScorecard, renderTimeline, renderOthers, renderCensusBody, renderSources];
    steps.forEach((fn) => { try { fn(); } catch (err) { console.error(err); } });
  }

  async function loadEvidence({ fresh = false } = {}) {
    skeleton($("#stats"), "stats");
    skeleton($("#tools-table"), "table");
    skeleton($("#unsolved-body"), "cards");
    const [census, audit, scorecard, pinscan, manual] = await Promise.all([
      tryData("census", { fresh }), tryData("audit", { fresh }), tryData("scorecard", { fresh }), tryData("pinscan", { fresh }), loadManual()]);
    Object.assign(DATA, { census, audit, scorecard, pinscan, manual });
    renderEvidence();
    const count = census ? census.active_payloads_blind : null;
    const heroCount = $("#hero-count");
    if (count) countUp(heroCount, count);
    else Sky.ready.then(() => { const c = Sky.context().counts; if (c.six_digit_active) countUp(heroCount, c.six_digit_active); });
    const satcat = census && (census.data_sources || {}).satcat;
    $("#footer-mode").textContent = LIVE
      ? (satcat ? `Data as of ${niceDate(satcat.fetched_at)}.` : "")
      : `Offline snapshot exported ${utc(SNAPSHOT.exported_at)}.`;
  }

  // =====================================================================
  // Your project: "Is your project blind?"
  // =====================================================================
  const SAMPLES = {
    python: "numpy>=1.26\nsgp4==2.12\nskyfield>=1.45\nrequests",
    pyproject: '[project]\nname = "my-tracker"\nversion = "0.1.0"\ndependencies = [\n    "sgp4==2.12",\n    "skyfield>=1.45",\n    "numpy>=1.26",\n]\n',
    node: '{\n  "name": "my-tracker",\n  "dependencies": {\n    "satellite.js": "^4.1.3",\n    "leaflet": "^1.9.4"\n  }\n}',
  };
  const REQ_LINE = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[[^\]]*\])?\s*((?:===|==|>=|<=|~=|!=|>|<)\s*[^;,\s]+(?:\s*,\s*(?:===|==|>=|<=|~=|!=|>|<)\s*[^;,\s]+)*)?\s*(;.*)?$/;
  const REQ_URL = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[[^\]]*\])?\s*@\s*\S+$/;
  function parseRequirement(text) {
    const line = text.trim();
    let m = line.match(REQ_LINE);
    if (m) return { name: m[1].toLowerCase(), spec: (m[3] || "").replace(/\s+/g, ""), eco: "pypi" };
    m = line.match(REQ_URL);
    return m ? { name: m[1].toLowerCase(), spec: "", eco: "pypi" } : null;
  }
  // Poetry's ^ and ~ and bare versions, as PEP 440 ranges.
  function poetrySpec(spec) {
    const s = String(spec).trim();
    if (!s || s === "*") return "";
    if (s[0] === "^" || (s[0] === "~" && s[1] !== "=")) { const hi = npmMax(s); return `>=${s.replace(/^[\^~]/, "")}${hi ? `,<${hi}` : ""}`; }
    if (/^\d/.test(s)) return `==${s}`;
    return s.replace(/\s+/g, "");
  }
  function parseToml(text) {
    const deps = [];
    let section = "", buffer = null;
    const pep621 = (key) => (section === "project" && key === "dependencies") || section === "project.optional-dependencies" || section === "dependency-groups";
    const poetry = () => /^tool\.poetry\.(dependencies|dev-dependencies|group\.[^.]+\.dependencies)$/.test(section);
    const takeArray = (chunk) => {
      for (const m of chunk.matchAll(/"([^"]*)"|'([^']*)'/g)) { const dep = parseRequirement(m[1] ?? m[2]); if (dep) deps.push(dep); }
    };
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s#.*$/, "").replace(/^#.*$/, "");
      if (buffer !== null) {
        buffer += ` ${line}`;
        if (line.includes("]")) { takeArray(buffer); buffer = null; }
        continue;
      }
      const sec = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*$/);
      if (sec) { section = sec[1].replace(/["']/g, "").trim(); continue; }
      const kv = line.match(/^\s*("?[A-Za-z0-9_.-]+"?)\s*=\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].replace(/"/g, "");
      const value = kv[2].trim();
      if (pep621(key) && value.startsWith("[")) {
        if (value.includes("]")) takeArray(value); else buffer = value;
      } else if (poetry() && key.toLowerCase() !== "python") {
        const version = value.startsWith("{") ? ((value.match(/version\s*=\s*["']([^"']+)["']/) || [])[1] || "") : value.replace(/^["']|["']$/g, "");
        deps.push({ name: key.toLowerCase(), spec: poetrySpec(version), eco: "pypi" });
      }
    }
    return deps;
  }
  function parseDeps(text) {
    const trimmed = text.trim();
    if (!trimmed) return { kind: "empty", deps: [] };
    if (trimmed.startsWith("{")) {
      let json;
      try { json = JSON.parse(trimmed); } catch (err) {
        return { kind: "package.json", deps: [], error: `This looks like a package.json, but it isn't valid JSON (${err.message}).` };
      }
      const deps = [];
      ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].forEach((key) => {
        Object.entries((json && json[key]) || {}).forEach(([name, spec]) => deps.push({ name: name.toLowerCase(), spec: String(spec), eco: "npm" }));
      });
      return { kind: "package.json", deps };
    }
    if (/^\s*\[[^\]]+\]\s*$/m.test(trimmed)) return { kind: "pyproject.toml", deps: parseToml(trimmed) };
    const deps = [];
    trimmed.split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.replace(/(^|\s)#.*$/, "").trim();
      if (!line || line.startsWith("-") || line.includes("://")) return;
      const dep = parseRequirement(line);
      if (dep) deps.push(dep);
    });
    return { kind: "requirements.txt", deps };
  }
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
  function npmMax(spec) {
    const t = spec.trim().replace(/^[v=]+/, "");
    if (!t || t === "*" || t === "latest" || t === "x" || /[<>|]|\s-\s/.test(t)) return null;
    const parts = (s) => { const n = (s.match(/\d+/g) || []).slice(0, 3).map(Number); while (n.length < 3) n.push(0); return n; };
    if (t[0] === "^") { const [a, b, c] = parts(t.slice(1)); return a > 0 ? `${a + 1}.0.0` : b > 0 ? `0.${b + 1}.0` : `0.0.${c + 1}`; }
    if (t[0] === "~") { const [a, b] = parts(t.slice(1)); return `${a}.${b + 1}.0`; }
    const pieces = t.split(".");
    if (pieces.some((p) => /^[xX*]$/.test(p))) {
      const fixedParts = pieces.filter((p) => /^\d+$/.test(p)).map(Number);
      if (!fixedParts.length) return null;
      fixedParts[fixedParts.length - 1] += 1;
      return fixedParts.join(".");
    }
    if (/^\d+(\.\d+){0,2}/.test(t)) { const [a, b, c] = parts(t); return `${a}.${b}.${c + 1}`; }
    return null;
  }
  function auditThresholds() {
    const ok = okRuns();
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
          return ["bad", `sgp4 ${b.exact}`, `In our test it ${run.result.summary.charAt(0).toLowerCase()}${run.result.summary.slice(1)}: it reported satellite ${JSON.stringify(run.result.alpha5_satnum_seen)} for #${(DATA.audit.target || {}).catalog_number}. Upgrade to ${th.sgp4} or later.`];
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
    const parsed = parseDeps($("#checker-input").value);
    const msg = (text, error = false) => { out.innerHTML = `<p class="checker-msg${error ? " checker-msg--error" : ""}">${text}</p>`; };
    if (parsed.kind === "empty") { msg("Paste the contents of a requirements.txt, pyproject.toml or package.json above, or try one of the examples."); return; }
    if (parsed.error) { msg(esc(parsed.error), true); return; }
    const n = parsed.deps.length;
    if (!n) { msg(`0 dependencies found. Paste the contents of a requirements.txt, pyproject.toml or package.json${parsed.kind === "package.json" ? " (this package.json has no dependencies)" : ""}.`); return; }
    const th = auditThresholds();
    const results = parsed.deps.map((d) => assessDep(d, th)).filter(Boolean);
    const found = `Read as ${parsed.kind}: ${plural(n, "dependency", "dependencies")} found`;
    if (!results.length) {
      msg(`${found}. None of them are libraries we audited (python-sgp4, Skyfield, satellite.js). For other parsers such as PyEphem or tle.js, see ${link(SOURCES.gpconf, "gpconf's findings")}.`);
      return;
    }
    const icon = { bad: ["Blind", "bad"], partial: ["Check", "partial"], good: ["OK", "good"], info: ["Note", "info"] };
    out.innerHTML = `<p class="checker-msg">${found}; ${plural(results.length, "is", "are")} audited.</p>
      <ul class="verdict-list">${results.map(([kind, what, why]) => `<li class="verdict-item">${pill(...icon[kind])}<div><span class="mono">${esc(what)}</span><p>${esc(why)}</p></div></li>`).join("")}</ul>`;
  }

  // =====================================================================
  // Your dish: sky plot, close-up and a data-age slider
  // =====================================================================
  const STATIONS = [
    { id: 2550, name: "USU GAS · Utah, USA", lat: 41.7, lon: -111.8, alt: 1382 },
    { id: 1696, name: "PE0SAT-31 · Netherlands", lat: 51.7, lon: 5.0, alt: 5 },
    { id: 2107, name: "JH4XSY · Japan", lat: 36.1, lon: 140.2, alt: 5 },
    { id: 1861, name: "LW2DYB · Argentina", lat: -38.3, lon: -57.9, alt: 10 },
  ];
  // Typical beamwidths (≈ 70 λ / D for dishes).
  const BEAMS = [
    { label: "X-band dish · 1°", v: 1 }, { label: "3 m S-band dish · 3°", v: 3 },
    { label: "UHF Yagi · 20°", v: 20 }, { label: "VHF Yagi · 30°", v: 30 },
  ];
  const DEFAULT_AGE_DAYS = 30;
  const VERDICT_TEXT = {
    on_target: ["On target", "the worst-case error stays well inside the beam."],
    marginal: ["Marginal", "the worst-case error eats most of the beam."],
    likely_miss: ["Likely miss", "the worst-case error is wider than the beam."],
    not_applicable: ["No verdict", "the error model doesn't apply to this orbit."],
  };
  const pointingVerdict = (errDeg, beam) => (errDeg <= beam / 4 ? "on_target" : errDeg <= beam / 2 ? "marginal" : "likely_miss");

  const Dish = (() => {
    const SIZE = 400, C = 200, R = 168;
    let autoRan = false, anim = 0;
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
          if (daz > 180) daz -= 360;
          if (daz < -180) daz += 360;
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
        return `<circle class="ring${alt === 0 ? " ring--horizon" : ""}" cx="${C}" cy="${C}" r="${r}"/><text class="lbl" x="${C + 4}" y="${C - r + 13}">${alt}°</text>`;
      }).join("");
      const card = [["N", 0], ["E", 90], ["S", 180], ["W", 270]].map(([t, az]) => {
        const [x, y] = polar(-9, az);
        return `<text class="cardinal" x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle">${t}</text>`;
      }).join("");
      return `<svg class="skyplot" viewBox="0 0 ${SIZE} ${SIZE}" role="img" aria-labelledby="skyplot-title" aria-describedby="cu-text">
        <title id="skyplot-title">Sky above the station: the satellite's real path, and where stale data would point the antenna</title>
        <line class="axis" x1="${C}" y1="${C - R}" x2="${C}" y2="${C + R}"/><line class="axis" x1="${C - R}" y1="${C}" x2="${C + R}" y2="${C}"/>
        ${rings}${card}
        <path class="track-true" id="plot-true" data-tip="Where the satellite really goes, from current orbit data"/>
        <path class="track-stale" id="plot-stale" data-tip="Where orbit data this old says it is: the same path, but early or late"/>
        <rect class="zoom-box" id="plot-zoom" data-tip="The area shown in the close-up"/>
        <line class="offset" id="plot-offset"/>
        <circle class="sat-true" id="plot-sat" r="5" data-tip="Where the satellite really is"/>
        <circle class="dish-dot" id="plot-dish" r="5" data-tip="Where the antenna points, following the old data"/>
      </svg>`;
    }
    // Close-up around the antenna's aim point, drawn to scale in degrees.
    function closeupSvg() {
      return `<svg class="skyplot" viewBox="0 0 200 200" role="img" aria-labelledby="closeup-title" aria-describedby="cu-text cu-scale-text">
        <title id="closeup-title">Close-up: the antenna beam, the error circle and the real satellite, to scale</title>
        <rect x="0.5" y="0.5" width="199" height="199" class="zoom-box"/>
        <line class="axis" x1="100" y1="6" x2="100" y2="194"/><line class="axis" x1="6" y1="100" x2="194" y2="100"/>
        <circle class="err" id="cu-err" cx="100" cy="100" r="0" data-tip="Worst-case pointing error for data this old"/>
        <circle class="beam" id="cu-beam" cx="100" cy="100" r="0" data-tip="The antenna beam (half the beamwidth each side of the aim point)"/>
        <line class="offset" id="cu-line" x1="100" y1="100"/>
        <circle class="dish-dot" cx="100" cy="100" r="4" data-tip="Where the antenna points"/>
        <circle class="sat-true" id="cu-sat" r="4.5" data-tip="Where the satellite really is"/>
        <line id="cu-scale" stroke="#f4f1ff" stroke-width="1.5" y1="186" y2="186" x1="12"/>
        <text class="lbl" id="cu-scale-lbl" x="12" y="180"></text>
      </svg>`;
    }

    function render(p, { sample = false } = {}) {
      const el = $("#pass-body");
      if (!p.found) {
        const titles = { always_visible: "Always above the horizon", below_horizon: "No pass in this window" };
        empty(el, titles[p.reason] || `No pass found for ${displayName(p.satellite.name) || p.satellite.catalog_number}`,
          `${p.message}${p.model_message ? ` ${p.model_message}` : ""}`);
        return;
      }
      const pass = p.pass;
      const beam = p.station.beamwidth_deg;
      const tc = (Date.parse(pass.culminate) - Date.parse(pass.rise)) / 1000;
      const model = p.error_model;
      const valid = p.model_valid !== false && model;
      const actualAge = clamp(p.data_age_days, 0, 30);
      dataChip($("#chip-dish"), { label: "Orbit data", iso: p.satellite.epoch });
      el.innerHTML = `${sample ? `<p class="note">Computed when this report was exported: #${esc(p.satellite.catalog_number)} over ${esc(STATIONS[0].name)} with a ${num(beam)}° dish. New checks need the live server.</p>` : ""}
        <div class="dish">
          <div class="card">${plotSvg()}
            <div class="plot-legend"><span><i></i>Real path</span><span><i class="stale"></i>Old data's path</span><span><i class="beam"></i>Beam</span><span><i class="err"></i>Error</span></div>
            <div class="plot-actions"><button class="btn btn--small" type="button" id="plot-play">▶ Play the pass</button>
              <span class="note">${pass.in_progress ? "Pass in progress now. " : ""}Hover the shapes for what they mean.</span></div>
          </div>
          <div class="dish__side">
            <div class="card">
              <p class="verdict" id="dish-verdict"></p>
              <p class="note" style="margin:var(--s2) 0 0">${esc(displayName(p.satellite.name))} (#${esc(p.satellite.catalog_number)}) · pass times from live orbit data, ${num(p.data_age_days, 1)} days old ${pill("live data", "info", "The pass itself is computed from the newest data")}</p>
            </div>
            ${valid ? `<div class="card slider">
              <div class="slider__top"><label for="age-slider">If your station's orbit data were this old</label><span class="slider__value" id="age-value"></span></div>
              <input type="range" id="age-slider" min="0" max="30" step="0.5" value="${DEFAULT_AGE_DAYS}" aria-describedby="age-help">
              <div class="slider__scale"><span>0 days</span><span>today's data: ${num(p.data_age_days, 1)} d</span><span>30 days</span></div>
              <p class="note" id="age-help" style="margin:0">Starts at a month-old TLE, like a station that stopped updating. Drag it, or <button class="link-btn" type="button" id="age-actual">use today's data age</button>.</p>
              <div class="closeup">${closeupSvg()}<div><p id="cu-text"></p><p class="note" id="cu-scale-text"></p></div></div>
            </div>` : `<div class="card"><p style="margin:0">${esc(p.model_message || "The error model doesn't apply to this orbit.")}</p></div>`}
            <div class="card"><dl class="kv">
              <dt>Rise · highest · set (UTC)</dt><dd>${esc(pass.rise.slice(11, 19))} · ${esc(pass.culminate.slice(11, 19))} · ${esc(pass.set.slice(11, 19))}</dd>
              <dt>Date</dt><dd>${esc(pass.culminate.slice(0, 10))}</dd>
              <dt>Highest elevation · azimuth</dt><dd>${num(pass.max_elevation_deg, 1)}° · ${num(pass.azimuth_at_max_deg, 1)}°</dd>
              <dt>Range at highest point</dt><dd>${num(pass.range_at_max_km)} km</dd>
              <dt>${term("beamwidth")}</dt><dd>${num(beam, 1)}°</dd>
              ${valid ? `<dt>Position error (worst)</dt><dd id="out-km">—</dd><dt>Pointing error (worst)</dt><dd id="out-deg">—</dd><dt>Early or late by</dt><dd id="out-s">—</dd>` : ""}
            </dl>
            <p class="note" style="margin:var(--s3) 0 0">${esc(p.model_source)}${p.upcoming_passes > 1 ? ` ${p.upcoming_passes} passes in the search window.` : ""}</p></div>
          </div>
        </div>`;

      const track = p.track || [];
      $("#plot-true").setAttribute("d", pathFor(track));
      let dtNow = 0, errDegNow = 0;
      const setMarkers = (t, dt) => {
        const real = at(track, t), pointed = at(track, t - dt);
        const [sx, sy] = polar(real.alt, real.az), [dx, dy] = polar(pointed.alt, pointed.az);
        $("#plot-sat").setAttribute("cx", sx); $("#plot-sat").setAttribute("cy", sy);
        $("#plot-dish").setAttribute("cx", dx); $("#plot-dish").setAttribute("cy", dy);
        const off = $("#plot-offset");
        off.setAttribute("x1", dx); off.setAttribute("y1", dy); off.setAttribute("x2", sx); off.setAttribute("y2", sy);
        return { real, pointed, dx, dy };
      };
      const update = () => {
        const v = $("#dish-verdict");
        if (!valid) {
          v.className = "verdict verdict--not_applicable";
          v.innerHTML = `<span>${VERDICT_TEXT.not_applicable[0]}</span>: ${VERDICT_TEXT.not_applicable[1]}`;
          $("#plot-stale").setAttribute("d", ""); setMarkers(tc, 0);
          $("#plot-zoom").setAttribute("width", 0);
          return;
        }
        const age = Number($("#age-slider").value);
        const errKm = model.at_epoch_km + model.growth_km_per_day.high * age;
        const errDeg = Math.atan2(errKm, pass.range_at_max_km) / DEG;
        errDegNow = errDeg;
        dtNow = errKm / pass.velocity_km_s;
        const verdict = pointingVerdict(errDeg, beam);
        $("#age-value").textContent = `${num(age, 1)} days`;
        $("#out-km").textContent = `${num(errKm, 1)} km`;
        $("#out-deg").textContent = `${num(errDeg, 2)}°`;
        $("#out-s").textContent = `${num(dtNow, 1)} s`;
        v.className = `verdict verdict--${verdict}`;
        v.innerHTML = `<small>With ${num(age, age % 1 ? 1 : 0)}-day-old orbit data and a ${num(beam, beam % 1 ? 1 : 0)}° beam</small><span>${VERDICT_TEXT[verdict][0]}</span>: ${VERDICT_TEXT[verdict][1]}`;
        $("#plot-stale").setAttribute("d", pathFor(track.map((pt) => at(track, pt.t - dtNow))));
        const m = setMarkers(tc, dtNow);
        // Close-up: centred on the aim point; the satellite sits errDeg away along its real direction of travel.
        const hw = Math.max(beam * 0.75, errDeg * 1.3, 0.3);
        const k = 90 / hw;
        let ux = ((m.real.az - m.pointed.az + 540) % 360 - 180) * Math.cos(m.pointed.alt * DEG), uy = m.real.alt - m.pointed.alt;
        const len = Math.hypot(ux, uy) || 1;
        ux /= len; uy /= len;
        const sx = 100 + ux * errDeg * k, sy = 100 - uy * errDeg * k;
        $("#cu-beam").setAttribute("r", ((beam / 2) * k).toFixed(1));
        $("#cu-err").setAttribute("r", Math.max(errDeg * k, 1).toFixed(1));
        $("#cu-sat").setAttribute("cx", sx.toFixed(1)); $("#cu-sat").setAttribute("cy", sy.toFixed(1));
        $("#cu-line").setAttribute("x2", sx.toFixed(1)); $("#cu-line").setAttribute("y2", sy.toFixed(1));
        const unit = hw > 6 ? 5 : hw > 2.5 ? 1 : hw > 1 ? 0.5 : 0.1;
        $("#cu-scale").setAttribute("x2", (12 + unit * k).toFixed(1));
        $("#cu-scale-lbl").textContent = `${unit}°`;
        const inside = errDeg <= beam / 2;
        $("#cu-text").innerHTML = `The antenna aims where ${num(age, age % 1 ? 1 : 0)}-day-old data says the satellite is. In the worst case the real satellite is <strong class="${inside ? "teal" : "pink"}">${num(errDeg, 2)}°</strong> away, ${inside ? "inside" : "outside"} the ${num(beam, beam % 1 ? 1 : 0)}° beam (±${num(beam / 2, beam % 2 ? 1 : 0)}°).`;
        $("#cu-scale-text").textContent = `Close-up: ${num(hw * 2, hw < 1 ? 2 : 1)}° across. The dashed path on the sky plot is ${num(dtNow, 1)} s behind the real one.`;
        // Box on the big plot showing the close-up area (at least 14 px so it stays visible).
        const boxPx = Math.max((hw * 2 / 90) * R, 14);
        const zoom = $("#plot-zoom");
        zoom.setAttribute("x", (m.dx - boxPx / 2).toFixed(1)); zoom.setAttribute("y", (m.dy - boxPx / 2).toFixed(1));
        zoom.setAttribute("width", boxPx.toFixed(1)); zoom.setAttribute("height", boxPx.toFixed(1));
      };
      if (valid) {
        $("#age-slider").addEventListener("input", update);
        $("#age-actual").addEventListener("click", () => { $("#age-slider").value = String(Math.round(actualAge * 2) / 2); update(); });
      }
      update();

      $("#plot-play").addEventListener("click", () => {
        cancelAnimationFrame(anim);
        const t0 = track[0].t, t1 = track[track.length - 1].t;
        if (REDUCED_MOTION) { setMarkers(tc, dtNow); return; }
        const start = performance.now(), duration = 6000;
        const step = (now) => {
          const k = clamp((now - start) / duration, 0, 1);
          setMarkers(t0 + (t1 - t0) * k, dtNow);
          if (k < 1) anim = requestAnimationFrame(step); else update();
        };
        anim = requestAnimationFrame(step);
      });
      bindPlotTips(el);
      return errDegNow;
    }

    function bindPlotTips(root) {
      const tip = $("#plot-tip");
      $$("[data-tip]", root).forEach((node) => {
        node.addEventListener("mouseenter", () => { tip.textContent = node.dataset.tip; tip.hidden = false; });
        node.addEventListener("mousemove", (e) => { tip.style.left = `${Math.min(e.clientX + 12, window.innerWidth - 310)}px`; tip.style.top = `${e.clientY + 12}px`; });
        node.addEventListener("mouseleave", () => { tip.hidden = true; });
      });
    }

    function friendlyPassError(err, catnr) {
      if (err.status === 404) return ["No orbit data", err.message.startsWith("No orbit data") ? err.message : `No orbit data for #${catnr}.`];
      if (err.status === 503) return ["Couldn't reach CelesTrak", err.message];
      if (err.status === 422) return ["Check the form", err.message];
      return ["Something went wrong", err.status ? `The server couldn't compute this pass (HTTP ${err.status}).` : err.message];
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
        const [title, message] = friendlyPassError(err, data.get("catnr"));
        failure($("#pass-body"), title, message);
      } finally {
        button.disabled = false;
      }
    }

    function init() {
      const form = $("#pass-form");
      $("#station-presets").innerHTML = STATIONS.map((s, i) => `<span style="display:inline-flex;align-items:center;gap:4px">
        <button type="button" class="chip${i === 0 ? " is-active" : ""}" data-station="${i}">${esc(s.name)}</button>
        <a class="note" href="https://network.satnogs.org/stations/${s.id}/" target="_blank" rel="noopener" aria-label="SatNOGS page for ${esc(s.name)}">↗</a></span>`).join("");
      $("#beam-presets").innerHTML = BEAMS.map((b) => `<button type="button" class="chip${b.v === 3 ? " is-active" : ""}" data-beam="${b.v}">${esc(b.label)}</button>`).join("");
      $$("[data-station]").forEach((btn) => btn.addEventListener("click", () => {
        const s = STATIONS[Number(btn.dataset.station)];
        form.lat.value = s.lat; form.lon.value = s.lon; form.alt.value = s.alt;
        $$("[data-station]").forEach((b) => b.classList.toggle("is-active", b === btn));
        if (LIVE) submit();
      }));
      $$("[data-beam]").forEach((btn) => btn.addEventListener("click", () => {
        form.beam.value = btn.dataset.beam;
        $$("[data-beam]").forEach((b) => b.classList.toggle("is-active", b === btn));
        if (LIVE) submit();
      }));
      form.beam.addEventListener("input", () => $$("[data-beam]").forEach((b) => b.classList.toggle("is-active", b.dataset.beam === form.beam.value)));
      if (!LIVE) {
        $$("input, button", form).forEach((n) => { n.disabled = true; });
        if (SNAPSHOT.sample_pass) render(SNAPSHOT.sample_pass, { sample: true });
        else empty($("#pass-body"), "Live feature", "The pointing check runs on the server: start it with python -m blindspot serve.");
        return;
      }
      form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
      const startOnce = () => { if (!autoRan) { autoRan = true; submit(); } };
      if ("IntersectionObserver" in window) {
        const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { startOnce(); io.disconnect(); } }, { rootMargin: "200px" });
        io.observe($("#dish"));
      } else startOnce();
    }
    function openFor(catnr) {
      $("#pass-form").catnr.value = String(catnr);
      autoRan = true;
      Router.go("dish");
      if (LIVE) submit();
    }
    return { init, openFor };
  })();

  // =====================================================================
  // Limits: where every number came from
  // =====================================================================
  function renderSources() {
    const { census, audit, scorecard, pinscan } = DATA;
    const rows = [];
    Object.values((census && census.data_sources) || {}).forEach((s) => rows.push([s.label, s.fetched_at, s.stale ? "download failed; older copy in use" : ""]));
    if (audit) rows.push(["Library audit", audit.generated_at, ""]);
    if (scorecard) rows.push(["PyPI, npm and GitHub (scorecard)", scorecard.generated_at, ""]);
    rows.push(["GitHub pin scan", pinscan ? pinscan.generated_at : null,
      pinscan ? `${num(pinTotal(pinscan))} pinned projects found` : (LIVE ? "not run yet (needs GITHUB_TOKEN)" : "not included in this snapshot")]);
    if (DATA.manual.length) rows.push(["Hand tests", DATA.manual.map((m) => m.recorded_at).sort().pop(), `${plural(DATA.manual.length, "tool", "tools")}`]);
    if (!LIVE) rows.push(["This snapshot exported", SNAPSHOT.exported_at, ""]);
    $("#sources-body").innerHTML = `<div class="sources">${rows.map(([label, iso, note]) => `<div><span>${esc(label)}</span>
      <span class="note">${iso ? `${esc(utc(iso))} · ${esc(ageText(iso))} ago` : ""}${iso && note ? " · " : ""}${esc(note)}</span></div>`).join("")}</div>`;
  }

  // =====================================================================
  // Navigation and boot
  // =====================================================================
  // =====================================================================
  // Entry screen: a slowly turning spiral galaxy and an Enter button. Shown once per browser session.
  // =====================================================================
  const Gate = (() => {
    const root = $("#gate");
    const canvas = $("#gate-canvas");
    const ctx = canvas.getContext("2d");
    const KEY = "blindspot-entered";
    let W = 0, H = 0, DPR = 1, R = 0, raf = 0, spin = 0, last = 0, field = [], onEnter = () => {};
    let galaxy = null;   // pre-rendered face-on galaxy; each frame only rotates and tilts this image

    // Two spiral arms with pink and lavender haze, a bright bulge and ~14,000 stars, drawn once.
    function build() {
      let seed = 3;
      const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
      R = Math.max(W, H) * 0.46;
      const size = Math.min(Math.round(R * 2 * DPR), 2400);
      const k = size / 2;   // galaxy radius in off-screen pixels
      galaxy = document.createElement("canvas");
      galaxy.width = galaxy.height = size;
      const g = galaxy.getContext("2d");
      g.translate(k, k);
      const armPoint = (t, arm, spread) => {
        const r = 0.06 + t * 0.94, th = arm * Math.PI + t * 4.4 + gauss() * spread;
        return [Math.cos(th) * r * k, Math.sin(th) * r * k];
      };
      g.globalCompositeOperation = "lighter";
      for (let i = 0; i < 380; i += 1) {   // haze along the arms
        const t = Math.pow(rand(), 0.9);
        const [x, y] = armPoint(t, i % 2, 0.35 - 0.15 * t);
        const rr = (0.05 + rand() * 0.09) * k * (1 - 0.4 * t);
        const tint = rand() < 0.55 ? "236,110,196" : "150,120,255";
        const grad = g.createRadialGradient(x, y, 0, x, y, rr);
        grad.addColorStop(0, `rgba(${tint},0.10)`); grad.addColorStop(1, `rgba(${tint},0)`);
        g.fillStyle = grad; g.beginPath(); g.arc(x, y, rr, 0, Math.PI * 2); g.fill();
      }
      const core = g.createRadialGradient(0, 0, 0, 0, 0, k * 0.42);
      core.addColorStop(0, "rgba(255,240,248,0.95)"); core.addColorStop(0.08, "rgba(255,190,230,0.6)");
      core.addColorStop(0.3, "rgba(200,110,210,0.22)"); core.addColorStop(1, "rgba(90,60,180,0)");
      g.fillStyle = core; g.beginPath(); g.arc(0, 0, k * 0.42, 0, Math.PI * 2); g.fill();
      const colors = ["255,240,248", "255,160,215", "200,182,255", "160,196,255"];
      const n = 14000;
      for (let i = 0; i < n; i += 1) {
        let x, y, c;
        if (rand() < 0.25) {
          const r = Math.pow(rand(), 2.4) * 0.24 * k, th = rand() * Math.PI * 2;
          x = Math.cos(th) * r; y = Math.sin(th) * r; c = rand() < 0.7 ? 0 : 1;
        } else {
          const t = Math.pow(rand(), 0.75);
          [x, y] = armPoint(t, i % 2, 0.5 - 0.28 * t);
          c = rand() < 0.45 ? 2 : rand() < 0.5 ? 1 : 3;
        }
        const sz = (0.6 + Math.pow(rand(), 4) * 2.2) * DPR;
        g.fillStyle = `rgba(${colors[c]},${0.25 + rand() * 0.7})`;
        g.fillRect(x - sz / 2, y - sz / 2, sz, sz);
      }
      field = Array.from({ length: 260 }, () => [rand() * W, rand() * H, rand() * 1.1 + 0.3, rand() * 0.5 + 0.15]);
    }
    function resize() {
      DPR = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
      build();
      if (REDUCED_MOTION) draw(performance.now());
    }
    function draw(now) {
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
      last = now;
      spin += dt * 0.03;
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      ctx.fillStyle = "#04030f";
      ctx.fillRect(0, 0, W, H);
      field.forEach(([x, y, r, a], i) => {
        ctx.fillStyle = `rgba(240,236,255,${REDUCED_MOTION ? a : a * (0.7 + 0.3 * Math.sin(now / 900 + i))})`;
        ctx.fillRect(x, y, r, r);
      });
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(-0.38);
      ctx.scale(1, 0.46);   // tilt the disc away from the viewer
      ctx.rotate(spin);
      ctx.drawImage(galaxy, -R, -R, R * 2, R * 2);
      ctx.restore();
      if (!REDUCED_MOTION) raf = requestAnimationFrame(draw);
    }
    function enter() {
      try { sessionStorage.setItem(KEY, "1"); } catch (_) { /* private mode: show the gate again next time */ }
      root.classList.add("is-leaving");
      document.documentElement.classList.remove("gate-open");
      setTimeout(() => {
        cancelAnimationFrame(raf);
        window.removeEventListener("resize", resize);
        document.documentElement.classList.add("entered");
        root.classList.remove("is-leaving");
      }, REDUCED_MOTION ? 0 : 800);
      onEnter();
    }
    const isOpen = () => document.documentElement.classList.contains("gate-open");
    // Calls back with true after the visitor presses Enter, or with false at once if the gate was already passed.
    function init(callback) {
      if (document.documentElement.classList.contains("entered")) { callback(false); return; }
      onEnter = () => callback(true);
      document.documentElement.classList.add("gate-open");
      $("#gate-enter").addEventListener("click", enter);
      window.addEventListener("resize", resize);
      resize();
      if (!REDUCED_MOTION) raf = requestAnimationFrame(draw);
      $("#gate-enter").focus({ preventScroll: true });
    }
    return { init, isOpen };
  })();

  // =====================================================================
  // Intro popup: the problem and the solution, in under a minute
  // =====================================================================
  const Intro = (() => {
    const dlg = $("#intro");
    function open() {
      if (dlg.open) return;
      if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
      dlg.scrollTop = 0;
      $("#intro-globe").focus({ preventScroll: true });
    }
    function close() {
      if (!dlg.open) return;
      if (typeof dlg.close === "function") dlg.close(); else dlg.removeAttribute("open");
    }
    function fill() {
      const c = DATA.census, el = $("#intro-numbers");
      if (!c) { el.hidden = true; return; }
      const pct = c.active_payloads_total ? (c.active_payloads_blind / c.active_payloads_total) * 100 : 0;
      el.innerHTML = `Right now <b class="pink">${num(c.active_payloads_blind)}</b> of the ${num(c.active_payloads_total)} active satellites (${num(pct, 1)}%) and ${num(c.blind_in_orbit)} objects in orbit have six-digit numbers, and about ${num(Math.round(c.assigned_per_week))} more are catalogued every week.`;
      el.hidden = false;
    }
    function init() {
      $("#intro-globe").addEventListener("click", () => { close(); Router.go("top"); });
      $$("[data-intro-go]").forEach((b) => b.addEventListener("click", () => { close(); Router.go(b.dataset.introGo); }));
      $("#about-intro").addEventListener("click", open);
      // A click on the backdrop (outside the dialog's box) closes it.
      dlg.addEventListener("click", (e) => {
        if (e.target !== dlg) return;
        const r = dlg.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
      });
    }
    return { init, open, fill };
  })();

  // =====================================================================
  // Pages: each navbar item is its own view, chosen by the URL hash (#how, #evidence, …).
  // A hash that names an element inside a view (#matrix, #pass-body) opens that view and scrolls to it.
  // =====================================================================
  const Router = (() => {
    const views = $$(".view");
    const HOME = "top";
    let current = null, first = true;
    function resolve(id) {
      const el = id ? document.getElementById(id) : null;
      const view = el ? el.closest(".view") : null;
      if (!view) return { view: document.getElementById(HOME), el: null };
      return { view, el: el === view ? null : el };
    }
    function show() {
      const id = decodeURIComponent(location.hash.slice(1)).replace(/^\//, "");
      if (id === "main") { $("#main").focus(); return; }
      const { view, el } = resolve(id);
      const changed = view !== current;
      if (changed) {
        Terms.hide(); // a tooltip belongs to the page it was opened on
        views.forEach((v) => { v.hidden = v !== view; v.classList.remove("is-entering"); });
        if (!REDUCED_MOTION && !first) { void view.offsetWidth; view.classList.add("is-entering"); }
        current = view;
        document.title = view.id === HOME ? "Blindspot: what orbit software can no longer see" : `${view.dataset.title} · Blindspot`;
        // Tables measured while hidden were 0 wide: let them re-measure now the view is visible.
        window.dispatchEvent(new Event("blindspot:view"));
      }
      // Underline the link for exactly this address if the navbar has one (Limits), else the page's link.
      const navLinks = $("#nav-links");
      const links = $$("a[href^='#']", navLinks);
      const exact = links.find((a) => a.getAttribute("href") === `#${id}`);
      links.forEach((a) => {
        const on = exact ? a === exact : a.getAttribute("href") === `#${view.id}`;
        a.classList.toggle("is-current", on);
        if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
        // On phones the navbar scrolls sideways: keep the current page's link in sight.
        if (on && navLinks.scrollWidth > navLinks.clientWidth) navLinks.scrollTo({ left: Math.max(a.offsetLeft - 16, 0) });
      });
      Sky.setActive(view.id === HOME && !Gate.isOpen());
      if (el) {
        if (el.tagName === "DETAILS") el.open = true;
        // Jump at once (a smooth scroll can be cut short by the page change), and again after the next
        // frame, once anything the page draws on arrival has taken its height.
        el.scrollIntoView({ block: "start", behavior: "instant" });
        requestAnimationFrame(() => requestAnimationFrame(() => el.scrollIntoView({ block: "start", behavior: "instant" })));
      } else {
        // A new page, or its own nav link pressed again: start at its top.
        window.scrollTo({ top: 0, left: 0, behavior: "instant" });
        if (changed && !first && view.id !== HOME) {
          const heading = view.querySelector("h2");
          if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); }
        }
      }
      first = false;
    }
    function go(id) {
      if (location.hash !== `#${id}`) history.pushState(null, "", `#${id}`);
      show();
    }
    function init() {
      window.addEventListener("hashchange", show);
      window.addEventListener("popstate", show);
      show();
    }
    return { init, show, go };
  })();

  function bindNav() {
    const nav = $("#top-nav");
    const onScroll = () => nav.classList.toggle("is-scrolled", window.scrollY > 10);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  async function boot() {
    drawStarfield();
    let resizeTimer = 0;
    window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawStarfield, 150); });
    $$(".js-day").forEach((n) => { n.textContent = daysSinceHeadline(); });
    Learner.init();
    Terms.init();
    bindCopyButtons();
    Overflow.init();
    Drawer.init();
    $("#try-input").addEventListener("input", renderTry);
    $$("[data-try]").forEach((b) => b.addEventListener("click", () => { $("#try-input").value = b.dataset.try; renderTry(); }));
    renderTry();
    $("#checker-run").addEventListener("click", runChecker);
    $$("[data-sample]").forEach((b) => b.addEventListener("click", () => { $("#checker-input").value = SAMPLES[b.dataset.sample]; runChecker(); }));

    if (LIVE) {
      STATUS = await api("/api/status").catch(() => null);
      CAN_ACT = !(STATUS && STATUS.read_only);
      if (STATUS && STATUS.read_only) {
        const banner = $("#mode-banner");
        banner.hidden = false;
        banner.textContent = "This server is read-only: downloads, re-tests and edits are switched off.";
      }
    } else {
      CAN_ACT = false;
    }
    if (!CAN_ACT) $$(".live-only").forEach((n) => { n.hidden = true; });

    if (CAN_ACT) {
      $("#refresh-census").addEventListener("click", (e) => runJob("/api/census/refresh", $("#job-census"), e.currentTarget, async () => {
        markHave("sky", "census");
        await loadEvidence({ fresh: true });
      }));
      $("#run-audit").addEventListener("click", (e) => {
        const input = $("#audit-target");
        const target = Number(input.value.trim());
        if (!/^\d{6}$/.test(input.value.trim()) || target < SIX || target > ALPHA5_MAX) {
          input.setAttribute("aria-invalid", "true");
          const job = $("#job-audit");
          job.hidden = false; job.className = "job job--failed";
          job.textContent = "The test satellite must be a catalog number from 100000 to 339999.";
          input.focus();
          return;
        }
        input.setAttribute("aria-invalid", "false");
        runJob("/api/audit/run", $("#job-audit"), e.currentTarget, async () => { markHave("audit"); await loadEvidence({ fresh: true }); }, { target });
      });
      $("#refresh-scorecard").addEventListener("click", (e) => runJob("/api/scorecard/refresh", $("#job-scorecard"), e.currentTarget, async () => { markHave("scorecard"); await loadEvidence({ fresh: true }); }));
      $("#run-pinscan").addEventListener("click", (e) => {
        if (STATUS && !STATUS.github_token) {
          const job = $("#job-pinscan");
          job.hidden = false; job.className = "job job--failed";
          job.innerHTML = '<div class="job__title">Needs a GitHub token</div>GitHub only allows code search with a token. Start the server with GITHUB_TOKEN set (no scopes needed) and try again.';
          return;
        }
        runJob("/api/pinscan/run", $("#job-pinscan"), e.currentTarget, async () => { markHave("pinscan"); await loadEvidence({ fresh: true }); });
      });
    }

    if (!LIVE) {
      const banner = $("#mode-banner");
      banner.hidden = false;
      banner.textContent = `Saved copy from ${niceDate(SNAPSHOT.exported_at)}, ${String(SNAPSHOT.exported_at).slice(11, 16)} UTC. To check passes over your own station, run the dashboard locally.`;
    }
    Dish.init();
    bindNav();
    Intro.init();
    Router.init();
    Gate.init((entered) => { if (entered) Intro.open(); Router.show(); });
    Sky.init();
    Bookmarks.init();
    await loadEvidence();
    Intro.fill();
  }

  boot();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", blindspotMain);
else blindspotMain();
