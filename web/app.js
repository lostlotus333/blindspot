/* Blindspot dashboard. Works in two modes:
 *  - live: talks to the FastAPI server (`python -m blindspot serve`)
 *  - snapshot: data embedded by `python -m blindspot export` (read-only, works offline)
 */
(() => {
  "use strict";

  const SNAPSHOT = window.BLINDSPOT_SNAPSHOT || null;
  const LIVE = SNAPSHOT === null;
  const HEADLINE_DATE = (SNAPSHOT && SNAPSHOT.headline_date) || "2026-07-11";
  const loaded = new Set();

  // ---------- helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (value, digits = 0) => (value === null || value === undefined || Number.isNaN(Number(value)))
    ? "—" : Number(value).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const pill = (label, kind) => `<span class="pill pill--${kind}">${esc(label)}</span>`;
  const dateOnly = (iso) => (iso ? String(iso).slice(0, 10) : "—");
  const utc = (iso) => (iso ? `${String(iso).replace("T", " ").slice(0, 19)} UTC` : "—");

  function daysSinceHeadline() {
    const start = Date.UTC(...HEADLINE_DATE.split("-").map((v, i) => Number(v) - (i === 1 ? 1 : 0)));
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return Math.floor((today - start) / 86400000);
  }

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
    } catch (err) {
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

  async function getData(name) {
    if (!LIVE) {
      const value = SNAPSHOT[name];
      if (!value) throw new ApiError(`This snapshot does not include ${name} results.`, 404);
      return value;
    }
    return api(`/api/${name}`);
  }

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

  async function loadSection(name, el, render, emptyInfo) {
    loading(el);
    try {
      render(await getData(name));
    } catch (err) {
      if (err.status === 404) empty(el, emptyInfo.title, err.message, LIVE ? emptyInfo.command : "");
      else failure(el, err.message, () => loadSection(name, el, render, emptyInfo));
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

  // ---------- Counter ----------
  // One point per UTC day (the last refresh of that day); a trend needs at least two days.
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
        <polyline points="${pts}" fill="none" stroke="#ffb547" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
      <p class="note">${num(values[0])} → ${num(values[values.length - 1])} across ${values.length} days
      (${dateOnly(history[0].at)} to ${dateOnly(history[history.length - 1].at)})</p></div>`;
  }

  function renderCensus(c) {
    const el = $("#census-body");
    const types = Object.entries(c.blind_by_type || {});
    const maxType = Math.max(1, ...types.map(([, n]) => n));
    el.innerHTML = `
      <div class="hero">
        <div class="card">
          <div class="hero__number" aria-label="${num(c.blind_in_orbit)} objects">${num(c.blind_in_orbit)}</div>
          <div class="hero__label">objects in orbit that TLE-only software cannot see</div>
          <div class="hero__sub">${num(c.blind_share_pct, 2)}% of the ${num(c.tracked_in_orbit)} tracked objects in orbit ·
            data from ${dateOnly(c.generated_at)}</div>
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
      <div class="card" style="margin-top:16px"><h3>Newest invisible objects</h3>
        ${c.newest_blind_objects && c.newest_blind_objects.length ? `<div class="table-wrap"><table>
          <thead><tr><th class="num">Catalog #</th><th>Name</th><th>COSPAR ID</th><th>Type</th><th>Launched</th><th>Owner</th></tr></thead>
          <tbody>${c.newest_blind_objects.map((o) => `<tr><td class="num">${esc(o.catalog_number)}</td><td>${esc(o.name)}</td>
            <td class="mono">${esc(o.object_id)}</td><td>${esc(o.type)}</td><td>${esc(o.launch_date)}</td><td>${esc(o.owner)}</td></tr>`).join("")}
          </tbody></table></div>` : '<p class="note">None yet.</p>'}
      </div>`;
  }

  // ---------- Audit ----------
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
        return `<tr><td class="mono">${esc(run.version)}${deps}</td><td>${pill(...VERDICT[r.verdict])}</td>
          <td>${checkPill(r.alpha5)}${r.alpha5 !== "pass" && r.alpha5_satnum_seen !== null ? `<div class="note">reported ID: ${esc(JSON.stringify(r.alpha5_satnum_seen))}</div>` : ""}</td>
          <td>${checkPill(r.omm)}</td><td>${r.stale_warning ? pill("warns", "good") : pill("silent", "warn")}</td>
          <td>${esc(r.summary)}</td></tr>`;
      }).join("")).join("");

    el.innerHTML = `
      <div class="card"><h3>Test object</h3>
        <p>${esc(a.target.name)} · catalog <strong class="mono">${esc(a.target.catalog_number)}</strong> · epoch ${esc(utc(a.target.epoch))}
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

  function renderManual(entries) {
    const el = $("#manual-body");
    const table = entries.length ? `<div class="table-wrap"><table><thead><tr><th>Tool</th><th>Version</th><th>Verdict</th>
      <th>Alpha-5</th><th>OMM</th><th>Stale warning</th><th>Evidence</th>${LIVE ? "<th></th>" : ""}</tr></thead><tbody>
      ${entries.map((m) => `<tr><td>${esc(m.tool)}</td><td class="mono">${esc(m.version)}</td><td>${pill(...VERDICT[m.verdict])}</td>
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
        <label>Version<input name="version" required maxlength="40" placeholder="2.3"></label>
        <label>Alpha-5 TLE<select name="alpha5">${options}</select></label>
        <label>OMM<select name="omm">${options.replace('value="not_tested"', 'value="not_tested" selected')}</select></label>
        <label>Stale warning<select name="stale_warning"><option value="">unknown</option><option value="true">warns</option><option value="false">silent</option></select></label>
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
        $("#manual-error").textContent = "";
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

  // ---------- Scorecard ----------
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
              : '<p class="note">None found for: alpha5, alpha-5, OMM, six-digit.</p>'}
          </div>
          ${(lib.errors || []).map((e) => `<p class="warn-text">⚠ ${esc(e)}</p>`).join("")}
          <p class="note"><a href="https://github.com/${esc(lib.repo)}" target="_blank" rel="noopener">${esc(lib.repo)}</a></p>
        </article>`;
      }).join("")}</div>
      <p class="note">"Sees since" is the earliest <em>tested</em> version that passed; add versions to the audit to narrow it down.
      Generated ${esc(utc(s.generated_at))}.</p>`;
  }

  // Marks every invalid input with aria-invalid and returns the first one (or null).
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

  // ---------- Pass check ----------
  function beamSvg(beamDeg, errors) {
    const half = beamDeg / 2;
    const extent = Math.max(half, errors.high) * 1.15;
    const r = (deg) => Math.max(2, (deg / extent) * 120);
    return `<svg class="beam-viz" viewBox="-140 -140 280 280" role="img"
      aria-label="Beam radius ${half.toFixed(2)} degrees, pointing error up to ${errors.high.toFixed(2)} degrees">
      <circle r="130" fill="none" stroke="#22304f"/>
      <line x1="-130" y1="0" x2="130" y2="0" stroke="#22304f"/><line x1="0" y1="-130" x2="0" y2="130" stroke="#22304f"/>
      <circle r="${r(half)}" fill="rgba(63,220,155,0.10)" stroke="#3fdc9b" stroke-width="2"/>
      <circle r="${r(errors.high)}" fill="none" stroke="#ff6464" stroke-dasharray="5 4" stroke-width="2"/>
      <circle r="${r(errors.nominal)}" fill="rgba(255,181,71,0.15)" stroke="#ffb547" stroke-width="2"/>
    </svg>
    <p class="note beam-legend"><span style="color:#3fdc9b">● half-beam ${half.toFixed(2)}°</span>
      <span style="color:#ffb547">● nominal ${errors.nominal.toFixed(2)}°</span>
      <span style="color:#ff6464">● worst ${errors.high.toFixed(2)}°</span></p>`;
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

  // ---------- tabs & boot ----------
  const SECTIONS = {
    counter: () => loadSection("census", $("#census-body"), renderCensus,
      { title: "No census yet", command: "python -m blindspot census" }),
    audit: () => loadSection("audit", $("#audit-body"), renderAudit,
      { title: "No audit yet", command: "python -m blindspot audit" }),
    scorecard: () => loadSection("scorecard", $("#scorecard-body"), renderScorecard,
      { title: "No scorecard yet", command: "python -m blindspot scorecard" }),
    pass: () => {},
  };

  function showTab(name) {
    if (!SECTIONS[name]) name = "counter";
    document.querySelectorAll(".tab").forEach((tab) => {
      const active = tab.dataset.tab === name;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".panel").forEach((panel) => { panel.hidden = panel.id !== `panel-${name}`; });
    if (!loaded.has(name)) { loaded.add(name); SECTIONS[name](); }
    if (location.hash !== `#${name}`) history.replaceState(null, "", `#${name}`);
  }

  function boot() {
    $("#days-since").textContent = `Day ${daysSinceHeadline()} since #100000`;
    document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => showTab(tab.dataset.tab)));
    if (LIVE) {
      $("#refresh-census").addEventListener("click", (e) => runJob("/api/census/refresh", $("#job-census"), e.currentTarget, SECTIONS.counter));
      $("#run-audit").addEventListener("click", (e) => runJob("/api/audit/run", $("#job-audit"), e.currentTarget, SECTIONS.audit, {}));
      $("#refresh-scorecard").addEventListener("click", (e) => runJob("/api/scorecard/refresh", $("#job-scorecard"), e.currentTarget, SECTIONS.scorecard));
    } else {
      document.querySelectorAll(".live-only").forEach((n) => { n.hidden = true; });
      const banner = $("#mode-banner");
      banner.hidden = false;
      banner.textContent = `Offline snapshot exported ${utc(SNAPSHOT.exported_at)}. Run the server for live refreshes.`;
    }
    setupPassForm();
    window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));
    showTab(location.hash.slice(1) || "counter");
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
