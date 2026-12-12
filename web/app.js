/* Blindspot dashboard. Works in two modes:
 *  - live: talks to the FastAPI server (`python -m blindspot serve`)
 *  - snapshot: data embedded by `python -m blindspot export` (read-only, works offline)
 */
// Runs once the DOM exists, whether loaded with `defer` (server) or inlined in <head> (offline export).
function blindspotMain() {
  "use strict";

  const SNAPSHOT = window.BLINDSPOT_SNAPSHOT || null;
  const LIVE = SNAPSHOT === null;
  const HEADLINE_DATE = (SNAPSHOT && SNAPSHOT.headline_date) || "2026-07-11";
  const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const INTRO_KEY = "blindspot.introSeen.v1";
  const loaded = new Set();
  const dataCache = new Map();

  // ---------- helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (value, digits = 0) => (value === null || value === undefined || value === "" || Number.isNaN(Number(value)))
    ? "—" : Number(value).toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const pill = (label, kind) => `<span class="pill pill--${kind}">${esc(label)}</span>`;
  const dateOnly = (iso) => (iso ? String(iso).slice(0, 10) : "—");
  const utc = (iso) => (iso ? `${String(iso).replace("T", " ").slice(0, 19)} UTC` : "—");
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const storage = {
    get(key) { try { return window.localStorage.getItem(key); } catch (_) { return null; } },
    set(key, value) { try { window.localStorage.setItem(key, value); } catch (_) { /* private mode */ } },
  };

  function daysSinceHeadline() {
    const [y, m, d] = HEADLINE_DATE.split("-").map(Number);
    const now = new Date();
    return Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(y, m - 1, d)) / 86400000);
  }

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
    } catch (_) {
      throw new ApiError("Cannot reach the Blindspot server. Is `python -m blindspot serve` running?", 0);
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
      if (!value) throw new ApiError(`This snapshot does not include ${name} results.`, 404);
      return value;
    }
    if (!fresh && dataCache.has(name)) return dataCache.get(name);
    const value = await api(`/api/${name}`);
    dataCache.set(name, value);
    return value;
  }
  // Resolves to the data, or null when it is missing; never rejects (used for optional context).
  const tryData = (name) => getData(name).catch(() => null);

  // ---------- states ----------
  const loading = (el, rows = 3) => {
    el.innerHTML = `<div class="skeleton skeleton--hero"></div>${'<div class="skeleton skeleton--row"></div>'.repeat(rows)}`;
  };
  const empty = (el, title, message, command) => {
    el.innerHTML = `<div class="state"><h3>${esc(title)}</h3><p>${esc(message)}</p>
      ${command ? `<p><code>${esc(command)}</code></p>` : ""}</div>`;
  };
  const failure = (el, message, retry) => {
    el.innerHTML = `<div class="state state--error"><h3>Something went wrong</h3><p>${esc(message)}</p>
      ${retry ? '<button class="btn" type="button" data-retry>Try again</button>' : ""}</div>`;
    if (retry) $("[data-retry]", el).addEventListener("click", retry);
  };

  async function loadSection(name, el, render, emptyInfo, { fresh = false } = {}) {
    loading(el);
    try {
      render(await getData(name, { fresh }));
    } catch (err) {
      if (err.status === 404) empty(el, emptyInfo.title, err.message, LIVE ? emptyInfo.command : "");
      else failure(el, err.message, () => loadSection(name, el, render, emptyInfo, { fresh: true }));
    }
  }

  // ---------- background jobs ----------
  async function runJob(url, jobEl, button, onDone, body) {
    button.disabled = true;
    jobEl.hidden = false;
    jobEl.className = "job";
    jobEl.innerHTML = `<div class="job__title"><span class="spinner"></span>Starting…</div>`;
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
      jobEl.innerHTML = `<div class="job__title">Failed</div>${esc(err.message)}`;
    } finally {
      button.disabled = false;
    }
  }

  function renderJob(el, job) {
    const title = job.state === "running" ? '<span class="spinner"></span>Working…'
      : job.state === "done" ? "Done" : `Failed: ${esc(job.error || "")}`;
    el.className = `job${job.state === "failed" ? " job--failed" : ""}`;
    el.innerHTML = `<div class="job__title">${title}</div>${job.log.map((l) => `<div>${esc(l)}</div>`).join("")}`;
    el.scrollTop = el.scrollHeight;
  }

  // =====================================================================
  // Starfield background
  // =====================================================================
  const Starfield = (() => {
    const canvas = $("#starfield");
    const ctx = canvas.getContext("2d");
    let stars = [];
    let w = 0, h = 0, last = 0;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.round(clamp((w * h) / 5200, 80, 320));
      stars = Array.from({ length: count }, () => ({
        x: Math.random() * w, y: Math.random() * h, r: Math.random() * 1.1 + 0.2,
        base: Math.random() * 0.5 + 0.25, phase: Math.random() * Math.PI * 2, speed: Math.random() * 0.8 + 0.2,
        tint: Math.random() < 0.12 ? "156,220,254" : Math.random() < 0.06 ? "240,163,94" : "230,230,240",
      }));
      draw(performance.now());
    }

    function draw(now) {
      ctx.clearRect(0, 0, w, h);
      const t = now / 1000;
      for (const s of stars) {
        const a = REDUCED_MOTION ? s.base : s.base + Math.sin(t * s.speed + s.phase) * 0.22;
        ctx.fillStyle = `rgba(${s.tint},${clamp(a, 0.05, 1)})`;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
      }
    }

    function loop(now) {
      if (now - last > 50) {           // ~20 fps is plenty for a twinkle
        for (const s of stars) { s.x -= 0.02 * s.speed; if (s.x < -2) s.x = w + 2; }
        draw(now); last = now;
      }
      requestAnimationFrame(loop);
    }

    function start() {
      resize();
      window.addEventListener("resize", resize);
      if (!REDUCED_MOTION) requestAnimationFrame(loop);
    }
    return { start };
  })();

  // =====================================================================
  // Intro: the problem in four steps
  // =====================================================================
  const Intro = (() => {
    const root = $("#intro");
    const steps = [...root.querySelectorAll(".intro__step")];
    const dots = [...root.querySelectorAll(".intro__dot")];
    const back = $("#intro-back");
    const next = $("#intro-next");
    let index = 0;
    let timers = [];
    let returnFocus = null;

    const clearTimers = () => { timers.forEach(clearTimeout); timers = []; };
    const later = (fn, ms) => timers.push(setTimeout(fn, REDUCED_MOTION ? 0 : ms));

    function renderOdometer(value) {
      const digits = String(value).split("");
      const el = $("#odometer");
      if (digits.length <= 5) {
        el.innerHTML = `<span class="odometer__frame">${digits.map((d) => `<span class="odometer__slot">${d}</span>`).join("")}</span>`;
      } else {
        el.innerHTML = `<span class="odometer__slot odometer__slot--over" title="Does not fit">${digits[0]}</span>
          <span class="odometer__frame">${digits.slice(1).map((d) => `<span class="odometer__slot">${d}</span>`).join("")}</span>`;
      }
    }

    function playOdometer() {
      $("#alpha5-demo").classList.remove("is-shown");
      const sequence = [99996, 99997, 99998, 99999, 100000];
      sequence.forEach((value, i) => later(() => renderOdometer(value), i * 520));
      later(() => $("#alpha5-demo").classList.add("is-shown"), sequence.length * 520 + 500);
    }

    async function playDots() {
      const grid = $("#dot-grid");
      const census = await tryData("census");
      const pct = census && census.active_payloads_total
        ? Math.max(1, Math.round((census.active_payloads_blind / census.active_payloads_total) * 100)) : 7;
      const six = new Set(Array.from({ length: pct }, (_, i) => Math.floor((i + 0.5) * (100 / pct))));
      grid.classList.remove("is-fading");
      grid.innerHTML = Array.from({ length: 100 }, (_, i) => `<span class="${six.has(i) ? "is-six" : ""}"></span>`).join("");
      $("#dot-caption").innerHTML = census
        ? `<strong>${pct} in every 100</strong> active satellites already have six-digit numbers (${num(census.active_payloads_blind)} today).`
        : `Every new satellite now has a six-digit number.`;
      later(() => grid.classList.add("is-fading"), 900);
      if (census) {
        $("#intro-final-text").innerHTML = `In a tool that only reads five-digit numbers, <strong>${num(census.blind_in_orbit)} objects</strong>
          simply vanish, and some libraries fail silently: no error, just the wrong satellite. Blindspot measures the gap
          and tests which libraries are fixed.`;
      }
    }

    function go(i) {
      clearTimers();
      index = clamp(i, 0, steps.length - 1);
      steps.forEach((s, k) => s.classList.toggle("is-active", k === index));
      dots.forEach((d, k) => { d.classList.toggle("is-active", k === index); d.setAttribute("aria-selected", String(k === index)); });
      back.disabled = index === 0;
      next.textContent = index === steps.length - 1 ? "Explore the sky →" : "Next";
      if (index === 2) playOdometer();
      if (index === 3) playDots();
    }

    function open() {
      returnFocus = document.activeElement;
      root.hidden = false;
      root.classList.remove("is-leaving");
      document.body.style.overflow = "hidden";
      go(0);
      next.focus();
    }

    function close() {
      clearTimers();
      storage.set(INTRO_KEY, "1");
      root.classList.add("is-leaving");
      document.body.style.overflow = "";
      setTimeout(() => { root.hidden = true; }, REDUCED_MOTION ? 0 : 500);
      const target = returnFocus && returnFocus !== document.body ? returnFocus : $("#sky-canvas");
      if (target && target.focus) target.focus({ preventScroll: true });
    }

    function onKey(event) {
      if (root.hidden) return;
      if (event.key === "Escape") { event.preventDefault(); close(); }
      else if (event.key === "ArrowRight") { event.preventDefault(); if (index < steps.length - 1) go(index + 1); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); go(index - 1); }
      else if (event.key === "Tab") {   // keep focus inside the dialog
        const focusable = [...root.querySelectorAll("button:not([disabled])")];
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }

    function init() {
      back.addEventListener("click", () => go(index - 1));
      next.addEventListener("click", () => (index === steps.length - 1 ? close() : go(index + 1)));
      $("#intro-skip").addEventListener("click", close);
      dots.forEach((d) => d.addEventListener("click", () => go(Number(d.dataset.goto))));
      document.addEventListener("keydown", onKey);
      $("#replay-intro").addEventListener("click", open);
      if (!storage.get(INTRO_KEY)) open();
    }
    return { init, open };
  })();

  // =====================================================================
  // Sky map: real satellites on real orbits, rendered on a canvas
  // =====================================================================
  const Sky = (() => {
    const MU = 398600.4418;            // km^3/s^2
    const RE = 6378.137;               // km
    const TWO_PI = Math.PI * 2;
    const DEG = Math.PI / 180;
    const SIX = 100000;
    const ALPHA5 = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const COLORS = { six: "240,163,94", five: "86,156,214", sel: "78,201,176" };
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
    let pos = new Float64Array(0);      // current ECI positions, 3 per object
    let scr = new Float32Array(0);      // screen x, y, depth, 3 per object
    let onScreen = new Uint8Array(0);   // 1 if drawn this frame (not hidden behind Earth)
    let views = [];
    let auditTarget = null;
    let counts = {};
    let view = { ...VIEW_DEFAULT, targetRadius: VIEW_DEFAULT.radius };
    let fly = null;
    let mode = "all";
    let playing = !REDUCED_MOTION;
    let speed = 60;
    let simTime = Date.now();
    let lastFrame = 0;
    let selected = -1, hovered = -1;
    let active = false, ready = false, rafId = 0;
    let lastPanelUpdate = 0, lastClockUpdate = 0;
    let pointers = new Map();
    let drag = null;
    let pinchStart = null;
    let readyResolve;
    const readyPromise = new Promise((r) => { readyResolve = r; });

    // ---------- orbital mechanics (two-body; good enough to animate, not to point an antenna) ----------
    function prepare(row, fields) {
      const f = (name) => row[fields[name]];
      const n = Number(f("mean_motion")) * TWO_PI / 86400;   // rad/s
      const e = Number(f("eccentricity"));
      const a = Math.cbrt(MU / (n * n));
      const i = Number(f("inclination")) * DEG, raan = Number(f("ra_of_asc_node")) * DEG, w = Number(f("arg_of_pericenter")) * DEG;
      const cO = Math.cos(raan), sO = Math.sin(raan), cw = Math.cos(w), sw = Math.sin(w), ci = Math.cos(i), si = Math.sin(i);
      const catnr = Number(f("catalog_number"));
      return {
        catnr, name: f("name") || `#${catnr}`, objectId: f("object_id"), alpha5: f("alpha5"), type: f("type"),
        owner: f("owner"), launch: f("launch_date"), epoch: f("epoch"), epochMs: Date.parse(f("epoch")),
        inc: Number(f("inclination")), ecc: e, meanMotion: Number(f("mean_motion")),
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

    const gmst = (t) => (((280.46061837 + 360.98564736629 * (t / 86400000 + 2440587.5 - 2451545.0)) % 360) + 360) % 360 * DEG;

    // ---------- view transform ----------
    let cyw = 1, syw = 0, cp = 1, sp = 0, scale = 1, cx = 0, cy = 0;
    function updateViewTransform() {
      cyw = Math.cos(view.yaw); syw = Math.sin(view.yaw); cp = Math.cos(view.pitch); sp = Math.sin(view.pitch);
      scale = Math.min(W, H) / 2 / view.radius;
      cx = W / 2; cy = H / 2;
    }
    // Returns [screenX, screenY, depth]; depth < 0 is in front of the Earth's centre.
    function project(x, y, z, out, off) {
      const x1 = x * cyw - y * syw;
      const y1 = x * syw + y * cyw;
      const y2 = y1 * cp - z * sp;
      const z2 = y1 * sp + z * cp;
      out[off] = cx + x1 * scale;
      out[off + 1] = cy - z2 * scale;
      out[off + 2] = y2;
      return x1 * x1 + z2 * z2;   // squared distance from the view axis (km^2), for occlusion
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
      const glow = ctx.createRadialGradient(cx, cy, r * 0.9, cx, cy, r * 1.25);
      glow.addColorStop(0, "rgba(86,156,214,0.28)");
      glow.addColorStop(1, "rgba(86,156,214,0)");
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(cx, cy, r * 1.25, 0, TWO_PI); ctx.fill();

      const body = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
      body.addColorStop(0, "#1d4f80");
      body.addColorStop(0.55, "#0f2c4c");
      body.addColorStop(1, "#071526");
      ctx.fillStyle = body;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, TWO_PI); ctx.fill();

      // Graticule, rotating with the Earth (sidereal time).
      ctx.lineWidth = 1;
      const line = (points, alpha) => {
        ctx.strokeStyle = `rgba(156,220,254,${alpha})`;
        ctx.beginPath();
        let pen = false;
        for (const [lat, lon] of points) {
          const la = lat * DEG, lo = lon * DEG + g;
          project(RE * Math.cos(la) * Math.cos(lo), RE * Math.cos(la) * Math.sin(lo), RE * Math.sin(la), tmpS, 0);
          if (tmpS[2] < 0) { if (pen) ctx.lineTo(tmpS[0], tmpS[1]); else ctx.moveTo(tmpS[0], tmpS[1]); pen = true; }
          else pen = false;
        }
        ctx.stroke();
      };
      for (let lat = -60; lat <= 60; lat += 30) {
        line(Array.from({ length: 73 }, (_, k) => [lat, k * 5]), lat === 0 ? 0.22 : 0.09);
      }
      for (let lon = 0; lon < 360; lon += 30) {
        line(Array.from({ length: 37 }, (_, k) => [-90 + k * 5, lon]), 0.09);
      }
      ctx.strokeStyle = "rgba(156,220,254,0.35)";
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, TWO_PI); ctx.stroke();
    }

    function drawPoints(front) {
      // Five-digit first, then six-digit on top so the subject of the story is never buried.
      for (const wantSix of [false, true]) {
        const color = wantSix ? COLORS.six : COLORS.five;
        const radius = wantSix ? 1.9 : 1.5;
        for (let i = 0; i < objs.length; i += 1) {
          const o = objs[i];
          if (o.six !== wantSix || !onScreen[i] || o.alpha < 0.02) continue;
          const depth = scr[i * 3 + 2];
          if ((depth < 0) !== front) continue;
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
        const isFront = tmpS[2] < 0;
        if (!hidden && isFront === front) { if (pen) ctx.lineTo(tmpS[0], tmpS[1]); else ctx.moveTo(tmpS[0], tmpS[1]); pen = true; }
        else pen = false;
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
      // Permanent labels for the two anchors of the story.
      ctx.font = "600 11px ui-monospace, Menlo, Consolas, monospace";
      for (const n of LABELLED) {
        const i = byNumber.get(n);
        if (i === undefined || !onScreen[i] || objs[i].alpha < 0.3 || i === selected) continue;
        const x = scr[i * 3], y = scr[i * 3 + 1];
        const label = n === 100000 ? "#100000 SARAMAGO" : "#25544 ISS";
        ctx.strokeStyle = "rgba(212,212,212,0.4)"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x + 16, y - 16); ctx.stroke();
        ctx.fillStyle = `rgba(${objs[i].six ? COLORS.six : COLORS.five},${objs[i].alpha})`;
        ctx.fillText(label, x + 19, y - 18);
      }
    }

    function targetAlpha(o) {
      if (mode === "legacy") return o.six ? 0 : 1;
      if (mode === "six") return o.six ? 1 : 0.07;
      return 1;
    }

    function drawFrame(now, still = false) {
      const dt = lastFrame ? clamp((now - lastFrame) / 1000, 0, 0.1) : 0;
      lastFrame = now;
      if (playing && !still) simTime += dt * 1000 * speed;

      // Smooth camera motion.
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
      if (selected >= 0 && now - lastPanelUpdate > 500) { lastPanelUpdate = now; updateLive(); }
    }

    function loop(now) {
      drawFrame(now);
      rafId = active ? requestAnimationFrame(loop) : 0;
    }
    function startLoop() { if (!rafId && active && ready) { lastFrame = 0; rafId = requestAnimationFrame(loop); } }

    // ---------- picking & interaction ----------
    function pick(x, y, radius = 11) {
      let best = -1, bestD = radius * radius;
      for (let i = 0; i < objs.length; i += 1) {
        if (!onScreen[i] || objs[i].alpha < 0.5) continue;
        const dx = scr[i * 3] - x, dy = scr[i * 3 + 1] - y;
        // Slight preference for front objects and six-digit ones when dots overlap.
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

    function hideHint() { $("#sky-hint").classList.add("is-hidden"); }

    function bindInteraction() {
      canvas.addEventListener("pointerdown", (event) => {
        try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* synthetic or already-released pointer */ }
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
          const dist = Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1);
          view.targetRadius = clamp(pinchStart.radius * (pinchStart.dist / dist), 7200, 60000);
          return;
        }
        if (drag) {
          const dx = p.x - drag.x, dy = p.y - drag.y;
          if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; canvas.classList.add("is-dragging"); fly = null; hideHint(); }
          if (drag.moved) {
            view.yaw = drag.yaw + dx * 0.006;
            view.pitch = clamp(drag.pitch + dy * 0.006, -1.45, 1.45);
            if (!rafId) drawFrame(performance.now(), true);
            tooltip.hidden = true;
          }
          return;
        }
        const i = pick(p.x, p.y);
        if (i !== hovered) { hovered = i; if (!rafId) drawFrame(performance.now(), true); }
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
      canvas.addEventListener("wheel", (event) => {
        event.preventDefault();
        view.targetRadius = clamp(view.targetRadius * Math.exp(event.deltaY * 0.0012), 7200, 60000);
        hideHint();
        if (!rafId) drawFrame(performance.now(), true);
      }, { passive: false });
      canvas.addEventListener("keydown", (event) => {
        const keys = { ArrowLeft: [-0.08, 0], ArrowRight: [0.08, 0], ArrowUp: [0, -0.08], ArrowDown: [0, 0.08] };
        if (keys[event.key]) {
          event.preventDefault(); fly = null;
          view.yaw += keys[event.key][0];
          view.pitch = clamp(view.pitch + keys[event.key][1], -1.45, 1.45);
        } else if (event.key === "+" || event.key === "=") { view.targetRadius = clamp(view.targetRadius / 1.25, 7200, 60000); }
        else if (event.key === "-" || event.key === "_") { view.targetRadius = clamp(view.targetRadius * 1.25, 7200, 60000); }
        else if (event.key === "Escape" && selected >= 0) { event.preventDefault(); deselect(); }
        else return;
        if (!rafId) drawFrame(performance.now(), true);
      });

      $("#sky-zoom-in").addEventListener("click", () => { view.targetRadius = clamp(view.targetRadius / 1.35, 7200, 60000); });
      $("#sky-zoom-out").addEventListener("click", () => { view.targetRadius = clamp(view.targetRadius * 1.35, 7200, 60000); });
      $("#sky-reset").addEventListener("click", () => {
        flyToAngles(VIEW_DEFAULT.yaw, VIEW_DEFAULT.pitch);
        view.targetRadius = VIEW_DEFAULT.radius;
      });
      $("#sky-play").addEventListener("click", () => setPlaying(!playing));
      $("#sky-speed").addEventListener("change", (event) => { speed = Number(event.target.value) || 60; });
      document.querySelectorAll("[data-view]").forEach((btn) => btn.addEventListener("click", () => setMode(btn.dataset.view)));
      new ResizeObserver(resize).observe(stage);
    }

    function setPlaying(value) {
      playing = value;
      $(".sky__time").classList.toggle("is-paused", !playing);
      $("#sky-play").setAttribute("aria-label", playing ? "Pause animation" : "Play animation");
    }

    function setMode(next) {
      mode = next;
      document.querySelectorAll("[data-view]").forEach((btn) => {
        const on = btn.dataset.view === mode;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-checked", String(on));
      });
      const note = $("#sky-legacy-note");
      if (mode === "legacy") {
        const broken = [];
        views.forEach((lib) => lib.versions.forEach((v) => { if (v.alpha5 !== "pass") broken.push(`${lib.display_name} ${v.version}`); }));
        note.innerHTML = `<strong>${num(counts.six_digit_shown)} satellites just disappeared.</strong>
          This is the sky in a tool that only reads five-digit TLE numbers${broken.length ? `, such as ${esc(broken.slice(0, 2).join(" or "))}` : ""}.
          No error. No warning.`;
        note.hidden = false;
        if (selected >= 0 && objs[selected].six) deselect();
      } else {
        note.hidden = true;
      }
      renderLegend();
    }

    function flyToAngles(yaw, pitch) {
      let delta = (yaw - view.yaw) % TWO_PI;
      if (delta > Math.PI) delta -= TWO_PI;
      if (delta < -Math.PI) delta += TWO_PI;
      fly = { start: performance.now(), duration: REDUCED_MOTION ? 1 : 900, fromYaw: view.yaw, toYaw: view.yaw + delta,
              fromPitch: view.pitch, toPitch: clamp(pitch, -1.45, 1.45) };
      startLoop();
    }

    function flyToObject(i) {
      eci(objs[i], simTime, tmp3, 0);
      const [x, y, z] = tmp3;
      const rho = Math.hypot(x, y);
      flyToAngles(Math.atan2(-x, -y), Math.atan2(z, rho));
      const r = Math.hypot(x, y, z);
      if (r * 1.3 > view.targetRadius) view.targetRadius = clamp(r * 1.35, 7200, 60000);
    }

    // ---------- side panel ----------
    function legendCounts() {
      const sixVisible = mode === "legacy" ? 0 : counts.six_digit_shown;
      const fiveVisible = mode === "six" ? 0 : counts.five_digit_shown;
      return { sixVisible, fiveVisible };
    }

    function renderLegend() {
      const { sixVisible, fiveVisible } = legendCounts();
      $("#sky-legend").innerHTML = `
        <div class="legend-row"><span class="legend-dot legend-dot--six"></span>Six-digit <b>${mode === "legacy" ? "hidden" : num(sixVisible)}</b></div>
        <div class="legend-row"><span class="legend-dot legend-dot--five"></span>Five-digit sample <b>${mode === "six" ? "dimmed" : num(fiveVisible)}</b></div>
        <div class="legend-row"><span class="legend-dot legend-dot--sel"></span>Selected</div>`;
    }

    function listButton(i, note) {
      const o = objs[i];
      return `<li><button type="button" data-sat="${i}"><span class="legend-dot ${o.six ? "legend-dot--six" : "legend-dot--five"}"></span>
        <span class="name">${esc(o.name)}${note ? ` <span class="note">· ${esc(note)}</span>` : ""}</span><span class="num">${o.catnr}</span></button></li>`;
    }

    function bindListButtons(root) {
      root.querySelectorAll("[data-sat]").forEach((btn) => btn.addEventListener("click", () => select(Number(btn.dataset.sat))));
    }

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
        <input id="sky-search" class="search" type="search" placeholder="Name or number, e.g. STARLINK or 100000" autocomplete="off">
        <ul class="sat-list" id="sky-results"></ul>
        <h3 class="side-title">Start here</h3>
        <ul class="sat-list">${spotlight.concat(newest).map(([i, note]) => listButton(i, note)).join("")}</ul>
        <p class="side-copy"><strong class="tx-six">${num(counts.six_digit_active)}</strong> of ${num(counts.active_total)} active satellites
          (${num(pct, 1)}%) have six-digit numbers. All of them are on the map, plus a sample of
          <strong class="tx-five">${num(counts.five_digit_shown)}</strong> older ones for comparison.</p>
        <button class="btn btn--ghost" type="button" id="try-legacy">See it as legacy software does →</button>`;
      bindListButtons(panel);
      $("#try-legacy").addEventListener("click", () => setMode("legacy"));
      const input = $("#sky-search");
      const results = $("#sky-results");
      input.addEventListener("input", () => {
        const q = input.value.trim().toLowerCase();
        if (!q) { results.innerHTML = ""; return; }
        const hits = [];
        for (let i = 0; i < objs.length && hits.length < 8; i += 1) if (objs[i].search.includes(q)) hits.push(i);
        results.innerHTML = hits.length ? hits.map((i) => listButton(i)).join("")
          : `<li class="note" style="padding:6px 8px">No satellite on the map matches “${esc(input.value.trim())}”.</li>`;
        bindListButtons(results);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { const first = results.querySelector("[data-sat]"); if (first) first.click(); }
      });
    }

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
        return `<span class="slots"><span class="is-over" title="Does not fit">${chars[0]}</span></span>
          <span class="slots">${chars.slice(1).map((c) => `<span>${c}</span>`).join("")}</span>`;
      }
      return `<span class="slots">${chars.map((c, k) => `<span class="${letter && k === 0 && /[A-Z]/.test(c) ? "is-letter" : ""}">${c}</span>`).join("")}</span>`;
    }

    function viewLine(v, o) {
      const parts = [];
      if (v.alpha5 === "pass") parts.push(`<span class="view__ok">TLE ✓ reads #${o.catnr}</span>`);
      else if (v.alpha5 === "raw_id") parts.push(`<span class="view__warn">TLE: ID stays as text “${esc(o.alpha5 || "")}”</span>`);
      else if (v.alpha5 === "wrong_id") parts.push(`<span class="view__bad">TLE ✗ wrong ID, no error</span>`);
      else if (v.alpha5 === "crash") parts.push(`<span class="view__bad">TLE ✗ crashes</span>`);
      else parts.push(`<span class="view__bad">TLE ✗ ${esc(String(v.alpha5 || "fails").replace("_", " "))}</span>`);
      if (v.omm === "pass") parts.push(`<span class="view__ok">OMM ✓</span>`);
      else if (v.omm === "unsupported") parts.push(`<span class="note">no OMM</span>`);
      else if (v.omm) parts.push(`<span class="view__bad">OMM ✗</span>`);
      return parts.join(" · ");
    }

    function renderDetail(i) {
      const o = objs[i];
      const perigee = o.perigee ?? o.a * (1 - o.e) - RE;
      const apogee = o.apogee ?? o.a * (1 + o.e) - RE;
      const periodMin = o.period ?? (TWO_PI / o.n) / 60;
      const ageDays = (Date.now() - o.epochMs) / 86400000;
      const letterValue = o.alpha5 ? ALPHA5.indexOf(o.alpha5[0]) + 10 : null;

      const numberBlock = o.six ? `
        <div class="numbox">
          <div class="numbox__row">${slotsHtml(o.catnr, { overflow: true })}<span class="slots-label">six digits, five slots</span></div>
          ${o.alpha5 ? `<div class="numbox__row">${slotsHtml(o.alpha5, { letter: true })}<span class="slots-label">Alpha-5 encoding</span></div>
          <p class="note" style="margin:0">${esc(o.alpha5[0])} = ${letterValue} → ${letterValue} × 10,000 + ${esc(o.alpha5.slice(1))} = ${o.catnr}.
            Tools must know this rule to read it.</p>` : `<p class="note" style="margin:0">Above the Alpha-5 range: only OMM can carry this number.</p>`}
        </div>` : `
        <div class="numbox">
          <div class="numbox__row">${slotsHtml(String(o.catnr).padStart(5, "0"))}<span class="slots-label">fits the five-character slot</span></div>
        </div>`;

      let viewsBlock;
      if (!views.length) {
        viewsBlock = `<p class="note">${LIVE ? "Run the library audit to see how each tool handles this." : "No audit results in this snapshot."}</p>`;
      } else if (!o.six) {
        viewsBlock = `<p class="note">Every audited library version reads five-digit numbers correctly. The ISS is the control object in our audit.</p>`;
      } else {
        viewsBlock = `<div class="views">${views.map((lib) => `<div><div class="view__lib">${esc(lib.display_name)}</div>
          <div class="view__rows">${lib.versions.map((v) => `<div class="view__row"><span class="mono">${esc(v.version)}</span><span>${viewLine(v, o)}</span></div>`).join("")}</div></div>`).join("")}</div>
          <p class="note">Measured on #${esc(auditTarget ? auditTarget.catalog_number : 100000)}; every six-digit object is encoded the same way.</p>`;
      }

      panel.innerHTML = `
        <div class="detail__head">
          <h3 class="detail__name">${esc(o.name)}</h3>
          <button class="icon-btn" type="button" id="sky-close" aria-label="Close details">×</button>
        </div>
        <div class="detail__pills">
          ${o.six ? pill("six-digit · invisible to TLE-only tools", "amber") : pill("five-digit · every tool sees it", "blue")}
          ${o.type ? pill(o.type, "neutral") : ""}
        </div>
        <div><h4 class="side-title">Catalog number</h4>${numberBlock}</div>
        <div class="detail__section"><h4 class="side-title">Right now <span class="note" style="text-transform:none;letter-spacing:0">(simulated clock)</span></h4>
          <dl class="kv">
            <dt>Altitude</dt><dd id="live-alt">—</dd>
            <dt>Over</dt><dd id="live-latlon">—</dd>
            <dt>Speed</dt><dd id="live-speed">—</dd>
          </dl></div>
        <div class="detail__section"><h4 class="side-title">Facts</h4>
          <dl class="kv">
            <dt>Catalog number</dt><dd>${o.catnr}</dd>
            <dt>International ID</dt><dd>${esc(o.objectId || "—")}</dd>
            <dt>Owner</dt><dd>${esc(o.owner || "—")}</dd>
            <dt>Launched</dt><dd>${esc(o.launch || "—")}</dd>
            <dt>Orbit</dt><dd>${esc(orbitClass(o))}</dd>
            <dt>Perigee – apogee</dt><dd>${num(perigee)} – ${num(apogee)} km</dd>
            <dt>Inclination</dt><dd>${num(o.inc, 1)}°</dd>
            <dt>Period</dt><dd>${num(periodMin, 1)} min</dd>
            <dt>Orbit data from</dt><dd>${esc(utc(o.epoch))}</dd>
            <dt>Data age</dt><dd>${num(ageDays, 1)} days</dd>
          </dl></div>
        <div class="detail__section"><h4 class="side-title">How software sees it</h4>${viewsBlock}</div>
        <div class="detail__actions">
          ${LIVE ? '<button class="btn btn--primary" type="button" id="sky-pass">Next pass over my station</button>' : ""}
          <button class="btn" type="button" id="sky-center">Center on map</button>
          <button class="btn btn--ghost" type="button" id="sky-back">All satellites</button>
        </div>`;
      $("#sky-close").addEventListener("click", deselect);
      $("#sky-back").addEventListener("click", deselect);
      $("#sky-center").addEventListener("click", () => flyToObject(i));
      if (LIVE) $("#sky-pass").addEventListener("click", () => openPassFor(o.catnr));
      updateLive();
    }

    function updateLive() {
      if (selected < 0) return;
      const altEl = $("#live-alt");
      if (!altEl) return;
      const o = objs[selected];
      eci(o, simTime, tmp3, 0);
      const r = Math.hypot(tmp3[0], tmp3[1], tmp3[2]);
      let lon = (Math.atan2(tmp3[1], tmp3[0]) - gmst(simTime)) / DEG;
      lon = ((lon + 540) % 360) - 180;
      const lat = Math.atan2(tmp3[2], Math.hypot(tmp3[0], tmp3[1])) / DEG;
      const speedKms = Math.sqrt(MU * (2 / r - 1 / o.a));
      altEl.textContent = `${num(r - RE)} km`;
      $("#live-latlon").textContent = `${num(Math.abs(lat), 1)}°${lat >= 0 ? "N" : "S"} ${num(Math.abs(lon), 1)}°${lon >= 0 ? "E" : "W"}`;
      $("#live-speed").textContent = `${num(speedKms, 2)} km/s`;
    }

    function select(i, { flyTo = true } = {}) {
      if (i < 0 || i >= objs.length) return;
      if (mode === "legacy" && objs[i].six) setMode("all");
      selected = i;
      renderDetail(i);
      if (flyTo) flyToObject(i);
      startLoop();
      if (!rafId) drawFrame(performance.now(), true);
      if (window.matchMedia("(max-width: 1100px)").matches) panel.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
    }

    function deselect() {
      selected = -1;
      renderOverview();
      if (!rafId) drawFrame(performance.now(), true);
    }

    // ---------- lifecycle ----------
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
      $("#status-sky").textContent = `${num(objs.length)} on map · ${num(counts.six_digit_shown)} six-digit`;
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
        const message = err.status === 404
          ? `<div class="state"><h3>No sky map yet</h3><p>${esc(err.message)}</p>${LIVE ? "<p><code>python -m blindspot census</code></p>" : ""}</div>`
          : `<div class="state state--error"><h3>Could not load the sky map</h3><p>${esc(err.message)}</p></div>`;
        panel.innerHTML = message;
        readyResolve(false);
      }
    }

    function setActive(on) {
      active = on;
      if (on) { resize(); startLoop(); }
    }

    function selectByNumber(n) {
      const i = byNumber.get(Number(n));
      if (i === undefined) return false;
      select(i);
      return true;
    }

    return { init, setActive, selectByNumber, has: (n) => byNumber.has(Number(n)), ready: readyPromise };
  })();

  // =====================================================================
  // Counter
  // =====================================================================
  function dailyHistory(history) {
    const byDay = new Map();
    (history || []).forEach((h) => { if (h && h.at) byDay.set(dateOnly(h.at), h); });
    return [...byDay.values()];
  }

  function sparkline(rawHistory) {
    const history = dailyHistory(rawHistory);
    if (history.length < 2) return "";
    const values = history.map((h) => h.blind_in_orbit);
    const min = Math.min(...values), max = Math.max(...values), span = max - min;
    const y = (v) => (span === 0 ? 28 : 50 - ((v - min) / span) * 44);
    const pts = values.map((v, i) => `${(i / (values.length - 1)) * 300},${y(v)}`).join(" ");
    return `<div class="card"><h3>Trend (daily, from your refreshes)</h3>
      <svg class="spark" viewBox="0 0 300 56" preserveAspectRatio="none" role="img" aria-label="Count over time">
        <polyline points="${pts}" fill="none" stroke="#f0a35e" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
      <p class="note">${num(values[0])} → ${num(values[values.length - 1])} across ${values.length} days
      (${dateOnly(history[0].at)} to ${dateOnly(history[history.length - 1].at)})</p></div>`;
  }

  function renderCensus(c) {
    const el = $("#census-body");
    const types = Object.entries(c.blind_by_type || {});
    const maxType = Math.max(1, ...types.map(([, n]) => n));
    const newest = c.newest_blind_objects || [];
    el.innerHTML = `
      <div class="hero">
        <div class="card">
          <div class="hero__number" aria-label="${num(c.blind_in_orbit)} objects">${num(c.blind_in_orbit)}</div>
          <div class="hero__label">objects in orbit that TLE-only software cannot see</div>
          <div class="hero__sub">${num(c.blind_share_pct, 2)}% of the ${num(c.tracked_in_orbit)} tracked objects in orbit · data from ${dateOnly(c.generated_at)}</div>
        </div>
        <div class="stats">
          <div class="stat"><div class="stat__value">${num(c.active_payloads_blind)}</div>
            <div class="stat__label">active payloads with six-digit numbers (of ${num(c.active_payloads_total)})</div></div>
          <div class="stat"><div class="stat__value">+${num(c.assigned_per_week, 1)}</div>
            <div class="stat__label">new six-digit numbers per week since the headline</div></div>
          <div class="stat"><div class="stat__value">${esc(c.highest_catalog_number ?? "—")}</div>
            <div class="stat__label">highest catalog number so far</div></div>
          <div class="stat"><div class="stat__value">${num(daysSinceHeadline())}</div>
            <div class="stat__label">days since #100000 (11 Jul 2026)</div></div>
        </div>
      </div>
      <div class="grid-2">
        <div class="card"><h3>What is invisible</h3><div class="bars">
          ${types.length ? types.map(([label, n]) => `<div class="bar"><span>${esc(label)}</span>
            <span class="bar__track"><span class="bar__fill" style="width:${(n / maxType) * 100}%"></span></span>
            <span class="bar__n">${num(n)}</span></div>`).join("") : '<p class="note">No six-digit objects in orbit.</p>'}
        </div>
        <p class="note">Active count source: ${esc(c.active_source)}.${c.blind_analyst_range ? ` Includes ${num(c.blind_analyst_range)} analyst objects (270000+).` : ""}</p></div>
        ${sparkline(c.history) || `<div class="card"><h3>Why it matters</h3><p class="note">The newest satellites are the
          ones most likely to fail in their first days, and the volunteer stations that help find them often run
          open-source tools. A tool that cannot read six-digit numbers silently drops exactly these satellites.</p></div>`}
      </div>
      <div class="card" style="margin-top:14px"><h3>Newest invisible objects</h3>
        ${newest.length ? `<div class="table-wrap"><table>
          <thead><tr><th class="num">Catalog #</th><th>Name</th><th>COSPAR ID</th><th>Type</th><th>Launched</th><th>Owner</th></tr></thead>
          <tbody>${newest.map((o) => `<tr><td class="num">${esc(o.catalog_number)}</td>
            <td>${Sky.has(o.catalog_number) ? `<button class="row-link" type="button" data-map="${esc(o.catalog_number)}" title="Show on the sky map">${esc(o.name)} ↗</button>` : esc(o.name)}</td>
            <td class="mono">${esc(o.object_id)}</td><td>${esc(o.type)}</td><td>${esc(o.launch_date)}</td><td>${esc(o.owner)}</td></tr>`).join("")}
          </tbody></table></div><p class="note">Names marked ↗ open on the sky map.</p>` : '<p class="note">None yet.</p>'}
      </div>`;
    el.querySelectorAll("[data-map]").forEach((btn) => btn.addEventListener("click", () => {
      showTab("sky");
      Sky.selectByNumber(btn.dataset.map);
    }));
  }

  // =====================================================================
  // Audit
  // =====================================================================
  const VERDICT = { sees: ["Sees it", "good"], partial: ["Partial", "warn"], blind: ["Blind", "bad"], harness_error: ["Harness error", "neutral"] };
  const CHECK = { pass: ["pass", "good"], raw_id: ["raw ID", "warn"], wrong_id: ["wrong ID", "bad"], bad_orbit: ["bad orbit", "bad"],
                  crash: ["crash", "bad"], unsupported: ["unsupported", "neutral"], not_tested: ["not tested", "neutral"] };
  const checkPill = (value) => pill(...(CHECK[value] || [value, "neutral"]));

  function renderAudit(a) {
    const el = $("#audit-body");
    const tle = a.target_tle || [];
    const highlight = (line) => `${esc(line.slice(0, 2))}<mark>${esc(line.slice(2, 7))}</mark>${esc(line.slice(7))}`;
    const groups = {};
    (a.runs || []).forEach((run) => { (groups[run.display_name] = groups[run.display_name] || []).push(run); });
    const rows = Object.entries(groups).map(([name, runs]) => `<tr class="group-row"><td colspan="6">${esc(name)}</td></tr>` +
      runs.map((run) => {
        if (run.status !== "ok") {
          return `<tr><td class="mono">${esc(run.version)}</td><td>${pill(run.status.replace("_", " "), "neutral")}</td>
            <td colspan="4" class="note">${esc(run.error || "")}</td></tr>`;
        }
        const r = run.result;
        const deps = run.versions && run.versions.sgp4 && run.library !== "sgp4" ? ` <span class="note">(sgp4 ${esc(run.versions.sgp4)})</span>` : "";
        return `<tr><td class="mono">${esc(run.version)}${deps}</td><td>${pill(...(VERDICT[r.verdict] || [r.verdict, "neutral"]))}</td>
          <td>${checkPill(r.alpha5)}${r.alpha5 !== "pass" && r.alpha5_satnum_seen !== null && r.alpha5_satnum_seen !== undefined ? `<div class="note">reported ID: ${esc(JSON.stringify(r.alpha5_satnum_seen))}</div>` : ""}</td>
          <td>${checkPill(r.omm)}</td><td>${r.stale_warning ? pill("warns", "good") : pill("silent", "warn")}</td>
          <td>${esc(r.summary)}</td></tr>`;
      }).join("")).join("");

    el.innerHTML = `
      <div class="card"><h3>Test object</h3>
        <p>${esc(a.target.name)} · catalog <strong class="mono tx-six">${esc(a.target.catalog_number)}</strong> · epoch ${esc(utc(a.target.epoch))}
        · control: ${esc(a.control.name)} (${esc(a.control.catalog_number)})</p>
        <div class="tle">${tle.map(highlight).join("\n")}</div>
        <p class="note">Highlighted: the five-character catalog field in Alpha-5 form. Results from ${esc(utc(a.generated_at))}
        on Python ${esc(a.environment && a.environment.python)}${a.environment && a.environment.node ? `, Node ${esc(a.environment.node)}` : ""}.</p>
      </div>
      <div class="card"><h3>Version matrix</h3>
        ${rows ? `<div class="table-wrap"><table><thead><tr><th>Version</th><th>Verdict</th><th>Alpha-5 TLE</th><th>OMM JSON</th>
          <th>30-day-old data</th><th>What it means</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : '<p class="note">No automated runs in this audit.</p>'}
        <p class="note">"raw ID" means the orbit is right but the catalog number stays as text such as "A0000", so lookups by
        number fail. "wrong ID" means it parsed without any error but reported a different satellite number: a silent failure.</p>
      </div>`;
    renderManual(a.manual || []);
  }

  function firstInvalidInput(form) {
    let first = null;
    form.querySelectorAll("input").forEach((input) => {
      if (input.type !== "url" && input.required && input.value.trim() === "") input.value = "";
      const ok = input.checkValidity();
      input.setAttribute("aria-invalid", String(!ok));
      if (!ok && !first) first = input;
    });
    return first;
  }

  function renderManual(entries) {
    const el = $("#manual-body");
    const table = entries.length ? `<div class="table-wrap"><table><thead><tr><th>Tool</th><th>Version</th><th>Verdict</th>
      <th>Alpha-5</th><th>OMM</th><th>Stale warning</th><th>Evidence</th>${LIVE ? "<th></th>" : ""}</tr></thead><tbody>
      ${entries.map((m) => `<tr><td>${esc(m.tool)}</td><td class="mono">${esc(m.version)}</td><td>${pill(...(VERDICT[m.verdict] || [m.verdict, "neutral"]))}</td>
        <td>${checkPill(m.alpha5)}</td><td>${checkPill(m.omm)}</td>
        <td>${m.stale_warning === null ? pill("unknown", "neutral") : m.stale_warning ? pill("warns", "good") : pill("silent", "warn")}</td>
        <td>${m.evidence_url ? `<a href="${esc(m.evidence_url)}" target="_blank" rel="noopener">link</a>` : "—"}
          ${m.notes ? `<div class="note">${esc(m.notes)}</div>` : ""}</td>
        ${LIVE ? `<td><button class="btn btn--small" data-del-tool="${esc(m.tool)}" data-del-version="${esc(m.version)}">Remove</button></td>` : ""}</tr>`).join("")}
      </tbody></table></div>` : '<p class="note">No hand-tested tools recorded yet. Gpredict and other desktop apps can\'t be probed automatically; test them by importing the TLE above and record what happens.</p>';
    const options = Object.keys(CHECK).map((k) => `<option value="${k}">${esc(CHECK[k][0])}</option>`).join("");
    el.innerHTML = `<div class="card"><h3>Hand-tested tools</h3>${table}
      ${LIVE ? `<form class="manual-form" id="manual-form" novalidate>
        <label>Tool<input name="tool" required maxlength="80" placeholder="Gpredict"></label>
        <label>Version<input name="version" required maxlength="40" placeholder="2.7"></label>
        <label>Alpha-5 TLE<select name="alpha5" class="select">${options}</select></label>
        <label>OMM<select name="omm" class="select">${options.replace('value="not_tested"', 'value="not_tested" selected')}</select></label>
        <label>Stale warning<select name="stale_warning" class="select"><option value="">unknown</option><option value="true">warns</option><option value="false">silent</option></select></label>
        <label class="wide">Evidence URL<input name="evidence_url" type="url" placeholder="https://…"></label>
        <label class="wide">Notes<input name="notes" maxlength="500"></label>
        <button class="btn" type="submit">Record result</button><span class="form-error" id="manual-error" role="alert"></span>
      </form>` : ""}</div>`;
    if (!LIVE) return;
    $("#manual-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target;
      const errorEl = $("#manual-error");
      errorEl.textContent = "";
      const invalid = firstInvalidInput(form);
      if (invalid) {
        errorEl.textContent = `Check “${invalid.closest("label").firstChild.textContent.trim()}”: ${invalid.validationMessage}`;
        invalid.focus();
        return;
      }
      const data = Object.fromEntries(new FormData(form));
      data.tool = data.tool.trim();
      data.version = data.version.trim();
      data.stale_warning = data.stale_warning === "" ? null : data.stale_warning === "true";
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      try {
        await api("/api/manual", { method: "POST", body: JSON.stringify(data) });
        renderManual(await api("/api/manual"));
      } catch (err) {
        errorEl.textContent = err.message;
        button.disabled = false;
      }
    });
    el.querySelectorAll("[data-del-tool]").forEach((btn) => btn.addEventListener("click", async () => {
      try {
        await api(`/api/manual?tool=${encodeURIComponent(btn.dataset.delTool)}&version=${encodeURIComponent(btn.dataset.delVersion)}`, { method: "DELETE" });
        renderManual(await api("/api/manual"));
      } catch (err) { $("#manual-error").textContent = err.message; }
    }));
  }

  // =====================================================================
  // Scorecard
  // =====================================================================
  const STATUS = {
    fixed_before_headline: ["Ready before the headline", "good"], fixed_after_headline: ["Fixed after the headline", "amber"],
    fixed: ["Fixed", "good"], partial: ["Partial", "warn"], fix_pending: ["Fix waiting", "warn"],
    fix_merged: ["Fix merged, not released", "warn"], fix_released: ["Fix released, untested", "amber"],
    not_started: ["Not started", "bad"], unknown: ["Not audited", "neutral"],
  };

  function renderScorecard(s) {
    const el = $("#scorecard-body");
    const counts = Object.entries(s.counts || {}).map(([k, v]) => `<strong>${v}</strong> ${esc((STATUS[k] || [k])[0].toLowerCase())}`).join(" · ");
    el.innerHTML = `<p class="score-summary">${num(daysSinceHeadline())} days after the headline: ${counts}</p>
      <div class="score-grid">${(s.libraries || []).map((lib) => {
        const [label, kind] = STATUS[lib.status] || [lib.status, "neutral"];
        const reach = lib.reach || {};
        const related = (lib.related_work || []).slice(0, 5);
        return `<article class="card score-card"><h3>${esc(lib.display_name)} ${pill(label, kind)}</h3>
          <p class="note">${esc(lib.notes)}</p>
          <dl class="kv">
            ${lib.first_passing_tested_version ? `<dt>Sees six-digit objects since (tested)</dt><dd>${esc(lib.first_passing_tested_version)} · ${esc(dateOnly(lib.first_passing_release_date))}</dd>` : ""}
            ${lib.first_alpha5_tested_version ? `<dt>Decodes Alpha-5 TLEs since</dt><dd>${esc(lib.first_alpha5_tested_version)} · ${esc(dateOnly(lib.first_alpha5_release_date))}</dd>` : ""}
            ${lib.silent_failure_versions && lib.silent_failure_versions.length ? `<dt>Silent failures in</dt><dd>${esc(lib.silent_failure_versions.join(", "))}</dd>` : ""}
            ${lib.fix_pr ? `<dt>Fix merged</dt><dd><a href="${esc(lib.fix_pr.url)}" target="_blank" rel="noopener">#${esc(lib.fix_pr.number)}</a> · ${esc(dateOnly(lib.fix_pr.merged_at))}</dd>
              <dt>First release with the fix</dt><dd>${lib.fix_released_in ? `${esc(lib.fix_released_in)} · ${esc(lib.fix_release_date)}` : "none yet"}</dd>` : ""}
            <dt>Versions tested</dt><dd>${esc((lib.tested_versions || []).join(", ") || "none")}</dd>
            <dt>Latest release</dt><dd>${esc(lib.latest_release || "—")} ${lib.latest_release_date ? `· ${esc(lib.latest_release_date)}` : ""}</dd>
            <dt>Downloads last week</dt><dd>${num(reach.downloads_last_week)}</dd>
            <dt>GitHub stars</dt><dd>${num(reach.stars)}</dd>
          </dl>
          <div><strong class="note">Related issues & PRs</strong>
            ${related.length ? `<ul class="related">${related.map((r) => `<li>${pill(r.state, r.state === "merged" ? "good" : r.state === "open" ? "warn" : "neutral")}
              <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.kind.toUpperCase())} #${esc(r.number)}</a> ${esc(r.title)}</li>`).join("")}</ul>`
              : '<p class="note">None found about catalog numbers or Alpha-5.</p>'}
          </div>
          ${(lib.errors || []).map((e) => `<p class="warn-text">⚠ ${esc(e)}</p>`).join("")}
          <p class="note"><a href="https://github.com/${esc(lib.repo)}" target="_blank" rel="noopener">${esc(lib.repo)}</a></p>
        </article>`;
      }).join("")}</div>
      <p class="note">"Sees since" is the earliest <em>tested</em> version that passed; add versions to the audit to narrow it down.
      Generated ${esc(utc(s.generated_at))}.</p>`;
  }

  // =====================================================================
  // Pointing check
  // =====================================================================
  function beamSvg(beamDeg, errors) {
    const half = beamDeg / 2;
    const extent = Math.max(half, errors.high) * 1.15;
    const r = (deg) => Math.max(2, (deg / extent) * 120);
    return `<svg class="beam-viz" viewBox="-140 -140 280 280" role="img"
      aria-label="Beam radius ${half.toFixed(2)} degrees, pointing error up to ${errors.high.toFixed(2)} degrees">
      <circle r="130" fill="none" stroke="#3c3c3c"/>
      <line x1="-130" y1="0" x2="130" y2="0" stroke="#2b2b2b"/><line x1="0" y1="-130" x2="0" y2="130" stroke="#2b2b2b"/>
      <circle r="${r(half)}" fill="rgba(78,201,176,0.10)" stroke="#4ec9b0" stroke-width="2"/>
      <circle r="${r(errors.high)}" fill="none" stroke="#f14c4c" stroke-dasharray="5 4" stroke-width="2"/>
      <circle r="${r(errors.nominal)}" fill="rgba(240,163,94,0.15)" stroke="#f0a35e" stroke-width="2"/>
    </svg>
    <p class="note beam-legend"><span style="color:#4ec9b0">● half-beam ${half.toFixed(2)}°</span>
      <span style="color:#f0a35e">● nominal ${errors.nominal.toFixed(2)}°</span>
      <span style="color:#f14c4c">● worst ${errors.high.toFixed(2)}°</span></p>`;
  }

  const VERDICT_TEXT = {
    on_target: "On target: the data is fresh enough for this antenna",
    marginal: "Marginal: worst-case error eats most of the beam",
    likely_miss: "Likely miss: worst-case error is wider than the beam",
  };

  function renderPass(p) {
    const el = $("#pass-body");
    if (!p.found) {
      empty(el, `No pass found for ${p.satellite.name || p.satellite.catalog_number}`, p.message);
      return;
    }
    const pass = p.pass;
    el.innerHTML = `<div class="card pass-result">
      <div>${beamSvg(p.station.beamwidth_deg, p.pointing_error_deg)}</div>
      <div>
        <p class="verdict verdict--${esc(p.verdict)}">${esc(VERDICT_TEXT[p.verdict])}</p>
        <p>${esc(p.satellite.name)} (${esc(p.satellite.catalog_number)}) · orbit data epoch ${esc(utc(p.satellite.epoch))}
          ${p.stale ? pill("stale data", "bad") : pill("fresh data", "good")}</p>
        <dl class="kv">
          <dt>Rise / max / set</dt><dd>${esc(pass.rise.slice(11, 19))} / ${esc(pass.culminate.slice(11, 19))} / ${esc(pass.set.slice(11, 19))} UTC (${esc(pass.culminate.slice(0, 10))})</dd>
          <dt>Max elevation · azimuth</dt><dd>${num(pass.max_elevation_deg, 1)}° · ${num(pass.azimuth_at_max_deg, 1)}°</dd>
          <dt>Range at max</dt><dd>${num(pass.range_at_max_km, 0)} km</dd>
          <dt>Data age at pass</dt><dd>${num(p.data_age_days, 2)} days</dd>
          <dt>Position error (low–high)</dt><dd>${num(p.position_error_km.low, 1)}–${num(p.position_error_km.high, 1)} km</dd>
          <dt>Pointing error (nominal / worst)</dt><dd>${num(p.pointing_error_deg.nominal, 2)}° / ${num(p.pointing_error_deg.high, 2)}°</dd>
          <dt>Beamwidth</dt><dd>${num(p.station.beamwidth_deg, 1)}°</dd>
          <dt>Timing error</dt><dd>~${num(p.timing_error_s.nominal, 1)} s</dd>
        </dl>
        <p class="note">${esc(p.model_source)} ${p.upcoming_passes > 1 ? `${p.upcoming_passes} passes in the search window.` : ""}</p>
      </div></div>`;
  }

  function setupPassForm() {
    const form = $("#pass-form");
    if (!LIVE) {
      form.querySelectorAll("input, select, button").forEach((n) => { n.disabled = true; });
      empty($("#pass-body"), "Live feature", "The pointing check runs against the server. Start it with:", "python -m blindspot serve");
      return;
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const errorEl = $("#pass-error");
      errorEl.textContent = "";
      const firstInvalid = firstInvalidInput(form);
      if (firstInvalid) {
        errorEl.textContent = `Check “${firstInvalid.closest("label").firstChild.textContent.trim()}”: ${firstInvalid.validationMessage}`;
        firstInvalid.focus();
        return;
      }
      const data = new FormData(form);
      const params = new URLSearchParams();
      ["catnr", "lat", "lon", "alt", "beam", "min_el", "hours"].forEach((k) => { if (data.get(k) !== "") params.set(k, data.get(k)); });
      if (data.get("start")) params.set("start", `${data.get("start")}Z`);
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      loading($("#pass-body"), 1);
      try {
        renderPass(await api(`/api/pass?${params}`));
      } catch (err) {
        if (err.status === 404) empty($("#pass-body"), "No orbit data for that satellite", err.message);
        else failure($("#pass-body"), err.message);
      } finally {
        button.disabled = false;
      }
    });
  }

  function openPassFor(catnr) {
    showTab("pass");
    const form = $("#pass-form");
    form.catnr.value = String(catnr);
    form.requestSubmit();
  }

  // =====================================================================
  // Tabs & boot
  // =====================================================================
  const CRUMBS = { sky: "/ sky-map", counter: "/ counter", audit: "/ library-audit", scorecard: "/ scorecard", pass: "/ pointing-check" };
  const SECTIONS = {
    sky: () => {},
    counter: async () => {
      loading($("#census-body"));
      await Sky.ready;    // so the newest-objects table can link to the map
      return loadSection("census", $("#census-body"), renderCensus, { title: "No census yet", command: "python -m blindspot census" });
    },
    audit: () => loadSection("audit", $("#audit-body"), renderAudit,
      { title: "No audit yet", command: "python -m blindspot audit" }),
    scorecard: () => loadSection("scorecard", $("#scorecard-body"), renderScorecard,
      { title: "No scorecard yet", command: "python -m blindspot scorecard" }),
    pass: () => {},
  };
  const RELOAD = {
    counter: () => loadSection("census", $("#census-body"), renderCensus, { title: "No census yet", command: "" }, { fresh: true }),
    audit: () => loadSection("audit", $("#audit-body"), renderAudit, { title: "No audit yet", command: "" }, { fresh: true }),
    scorecard: () => loadSection("scorecard", $("#scorecard-body"), renderScorecard, { title: "No scorecard yet", command: "" }, { fresh: true }),
  };

  function showTab(name) {
    if (!SECTIONS[name]) name = "sky";
    document.querySelectorAll(".activity__btn").forEach((tab) => {
      const on = tab.dataset.tab === name;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll(".panel").forEach((panel) => { panel.hidden = panel.id !== `panel-${name}`; });
    $("#crumb").textContent = CRUMBS[name];
    Sky.setActive(name === "sky");
    if (!loaded.has(name)) { loaded.add(name); SECTIONS[name](); }
    if (location.hash !== `#${name}`) history.replaceState(null, "", `#${name}`);
  }

  async function fillStatus() {
    const census = await tryData("census");
    $("#status-data").textContent = census ? `data ${dateOnly(census.generated_at)}` : "no census yet";
  }

  function boot() {
    Starfield.start();
    $("#days-since").textContent = `Day ${daysSinceHeadline()} since #100000`;
    document.querySelectorAll(".activity__btn").forEach((tab) => tab.addEventListener("click", () => showTab(tab.dataset.tab)));
    if (LIVE) {
      $("#status-mode").textContent = "● live server";
      $("#refresh-census").addEventListener("click", (e) => runJob("/api/census/refresh", $("#job-census"), e.currentTarget, async () => {
        dataCache.delete("sky");
        await RELOAD.counter();
        fillStatus();
      }));
      $("#run-audit").addEventListener("click", (e) => runJob("/api/audit/run", $("#job-audit"), e.currentTarget, RELOAD.audit, {}));
      $("#refresh-scorecard").addEventListener("click", (e) => runJob("/api/scorecard/refresh", $("#job-scorecard"), e.currentTarget, RELOAD.scorecard));
    } else {
      document.querySelectorAll(".live-only").forEach((n) => { n.hidden = true; });
      $("#app").classList.add("is-offline");
      $("#status-mode").textContent = `◌ offline snapshot · ${utc(SNAPSHOT.exported_at)}`;
      const banner = $("#mode-banner");
      banner.hidden = false;
      banner.textContent = `Offline snapshot exported ${utc(SNAPSHOT.exported_at)}. Everything works except the pointing check, which needs the server.`;
    }
    setupPassForm();
    fillStatus();
    Sky.init();
    window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));
    showTab(location.hash.slice(1) || "sky");
    Intro.init();
  }

  boot();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", blindspotMain);
else blindspotMain();
