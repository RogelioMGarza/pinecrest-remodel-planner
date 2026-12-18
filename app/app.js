/* Pinecrest Golf Park · Remodel Planner (SYNTHETIC DATA) — contract v1.0
   Routes:  #/                    Level 1  overview of the 3 courses
            #/course/C1           Level 2  diagnostics for one course
            #/hole/E04            Level 3  hole detail + supporting records
   Query (kept across levels): ?from=YYYY-MM-DD&to=YYYY-MM-DD&level=Beginner|Intermediate|Advanced&page=N */
(() => {
  "use strict";
  const CFG = window.GOLF_CONFIG;
  const SEASON = { from: "2025-11-01", to: "2026-10-31" };
  const PRESETS = [
    { id: "season", label: "Full season · Nov 2025 – Oct 2026", from: "2025-11-01", to: "2026-10-31" },
    { id: "h2", label: "Last 6 months · May – Oct 2026", from: "2026-05-01", to: "2026-10-31" },
    { id: "h1", label: "First 6 months · Nov 2025 – Apr 2026", from: "2025-11-01", to: "2026-04-30" },
    { id: "summer", label: "Summer 2026 · Jun – Aug", from: "2026-06-01", to: "2026-08-31" },
    { id: "custom", label: "Custom range…" },
  ];
  const LEVELS = ["Beginner", "Intermediate", "Advanced"];
  const STATUS = {
    ok:   { label: "On target",          icon: "✓", cls: "s-good", fill: "f-good" },
    off:  { label: "Off-tier · allowed", icon: "▲", cls: "s-warn", fill: "f-warn" },
    must: { label: "Must change",        icon: "✕", cls: "s-crit", fill: "f-crit" },
    na:   { label: "Insufficient data",  icon: "?", cls: "s-na",   fill: "f-na" },
  };
  const FEATURES = [
    { key: "green_slope_pct", label: "Green slope", unit: "%", dp: 1 },
    { key: "bunker_area_sqm", label: "Sand area", unit: "m²", dp: 0 },
    { key: "lake_coverage_pct", label: "Lake on route", unit: "%", dp: 0 },
    { key: "river_length_m", label: "River in hole", unit: "m", dp: 0 },
    { key: "elevation_change_ft", label: "Elevation (uphill +)", unit: "ft", dp: 0 },
    { key: "dogleg_angle_deg", label: "Dogleg", unit: "°", dp: 0 },
    { key: "length_over_ref_yd", label: "Length vs par norm", unit: "yd", dp: 0 },
  ];
  const BUCKETS = [
    { key: "le_m1", label: "Birdie or better" }, { key: "p0", label: "Par" }, { key: "p1", label: "Bogey (+1)" },
    { key: "p2", label: "Double (+2)" }, { key: "p3", label: "Triple (+3)" }, { key: "ge_p4", label: "+4 or worse" },
  ];

  const $ = (s, r = document) => r.querySelector(s);
  const main = $("#main");
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, dp = 2) => (v === null || v === undefined || Number.isNaN(+v)) ? "—" : (+v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const signed = (v, dp = 2) => (v === null || v === undefined) ? "—" : ((+v > 0 ? "+" : "") + num(v, dp));
  const pct = (a, b) => b ? Math.round((100 * a) / b) : 0;
  const fmtDate = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  /* ---------------- state & routing ---------------- */
  function parseHash() {
    const h = location.hash.replace(/^#/, "") || "/";
    const [path, qs] = h.split("?");
    const q = new URLSearchParams(qs || "");
    const parts = path.split("/").filter(Boolean);
    const valid = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "") && d >= SEASON.from && d <= SEASON.to;
    let from = valid(q.get("from")) ? q.get("from") : SEASON.from;
    let to = valid(q.get("to")) ? q.get("to") : SEASON.to;
    if (from > to) [from, to] = [to, from];
    const level = LEVELS.includes(q.get("level")) ? q.get("level") : null;
    const page = Math.max(0, parseInt(q.get("page") || "0", 10) || 0);
    if (parts[0] === "course" && parts[1]) return { route: "course", id: parts[1], from, to, level, page };
    if (parts[0] === "hole" && parts[1]) return { route: "hole", id: parts[1], from, to, level, page };
    return { route: "overview", id: null, from, to, level, page };
  }
  function href(route, id, extra = {}) {
    const s = { ...parseHash(), ...extra };
    const q = new URLSearchParams();
    if (s.from !== SEASON.from || s.to !== SEASON.to) { q.set("from", s.from); q.set("to", s.to); }
    if (extra.level !== undefined ? extra.level : (route === "hole" && s.level)) q.set("level", extra.level ?? s.level);
    if (extra.page) q.set("page", extra.page);
    const path = route === "overview" ? "/" : `/${route}/${encodeURIComponent(id)}`;
    const qs = q.toString();
    return "#" + path + (qs ? "?" + qs : "");
  }
  const go = (h) => { if (location.hash === h) render(); else location.hash = h; };

  /* ---------------- API ---------------- */
  const cache = new Map();
  async function rpc(fn, args) {
    const k = fn + JSON.stringify(args);
    if (cache.has(k)) return cache.get(k);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(`${CFG.url}/rest/v1/rpc/${fn}`, {
        method: "POST", signal: ctrl.signal,
        headers: { apikey: CFG.key, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(args),
      });
      if (!res.ok) {
        let msg = `${res.status} ${res.statusText}`;
        try { const j = await res.json(); msg = j.message || j.hint || msg; } catch { /* keep status text */ }
        throw new Error(msg);
      }
      const data = await res.json();
      cache.set(k, data);
      return data;
    } catch (e) {
      if (e.name === "AbortError") throw new Error("The data service took too long to respond (it may be waking up). Try again in a few seconds.");
      throw e;
    } finally { clearTimeout(timer); }
  }

  /* ---------------- shared UI ---------------- */
  // "Explain with AI" buttons: hidden unless /api/ai-status answers - see ai.js
  function aiBtn(topic, label, subject) { return `<button type="button" class="ai-btn" data-ai="${topic}" data-subject="${esc(subject)}">✦ ${esc(label)}</button>`; }
  function termBtn(term, value) { return `<button type="button" class="ai-term" data-ai="term" data-term="${term}" data-value="${esc(value ?? "")}" aria-label="Explain this with AI" title="Explain with AI">?</button>`; }
  const r3 = (v) => (v === null || v === undefined ? null : Math.round(v * 1000) / 1000);
  // Pre-computed fit-rule checks (facts, not for the AI to re-derive)
  function fitChecks(c, holes, mustList) {
    const avg = c.course_difficulty;
    const inBand = avg === null || avg === undefined ? null : avg >= c.target_min && avg < c.target_max;
    const two = holes.filter((h) => h.tier_gap !== null && Math.abs(h.tier_gap) >= 2).map((h) => h.hole_id);
    const off = holes.filter((h) => h.tier_gap !== null && Math.abs(h.tier_gap) === 1).map((h) => h.hole_id);
    const onT = holes.filter((h) => h.tier_gap === 0).map((h) => h.hole_id);
    const reasons = [];
    if (inBand === false) reasons.push(`course average ${r3(avg)} is outside the ${c.target_tier} band [${c.target_min}, ${c.target_max})`);
    if (two.length) reasons.push(`hole(s) two tiers away (never allowed): ${two.join(", ")}`);
    if (off.length + two.length > c.max_off_tier_holes) reasons.push(`${off.length + two.length} off-tier holes, more than the ${c.max_off_tier_holes} allowed`);
    return {
      RULE_CHECKS_ALREADY_COMPUTED: true,
      course_average: r3(avg), average_inside_target_band: inBand,
      holes_on_target: onT, holes_one_tier_off: off, max_off_tier_holes_allowed: c.max_off_tier_holes, holes_two_tiers_away: two,
      fits: c.course_fits, reasons_it_does_not_fit: reasons.length ? reasons : (c.course_fits ? [] : ["not rated"]),
      holes_to_remodel: mustList || [],
    };
  }
  function chip(st) { const s = STATUS[st]; return `<span class="chip ${s.cls}"><i aria-hidden="true">${s.icon}</i>${s.label}</span>`; }
  function holeStatus(h, mustSet) {
    if (h.difficulty_index === null || h.difficulty_index === undefined) return "na";
    if (mustSet.has(h.hole_id)) return "must";
    return h.tier_gap !== 0 ? "off" : "ok";
  }
  function courseStatusChip(c) {
    if (c.course_fits === null || c.course_fits === undefined) return chip("na");
    return c.course_fits ? `<span class="chip s-good"><i aria-hidden="true">✓</i>Fits its level</span>`
                         : `<span class="chip s-crit"><i aria-hidden="true">✕</i>Does not fit</span>`;
  }
  function crumbs(items) {
    $("#crumbs").innerHTML = items.map((it, i) => i === items.length - 1
      ? `<span aria-current="page">${esc(it.label)}</span>`
      : `<a href="${it.href}">${esc(it.label)}</a><span class="sep" aria-hidden="true">›</span>`).join("");
  }
  function skeleton(blocks) { main.innerHTML = blocks.map((h) => `<div class="skel" style="height:${h}px;margin-top:16px" aria-hidden="true"></div>`).join("") + `<p class="sub" style="margin-top:8px">Loading…</p>`; }
  function showError(err, retry) {
    main.innerHTML = `<div class="error" role="alert"><strong>Couldn't load the data.</strong>
      <p class="sub" style="margin:6px 0 10px">${esc(err.message || err)}</p>
      <button type="button" id="retryBtn">Try again</button> <a href="#/" style="margin-left:8px">Back to overview</a></div>`;
    $("#retryBtn").onclick = retry;
  }
  function notFound(what) {
    main.innerHTML = `<div class="empty"><strong>${esc(what)} not found</strong>It may have been renamed. <a href="#/">Go to the overview</a>.</div>`;
  }
  function insufficient(extra = "") {
    return `<div class="empty"><strong>Insufficient data for this period</strong>The Difficulty Index needs at least 30 scores from each skill level.
      ${extra} <a href="${href(parseHash().route, parseHash().id, { from: SEASON.from, to: SEASON.to })}">Use the full season</a>.</div>`;
  }

  /* ---------------- filters ---------------- */
  function syncFilters() {
    const s = parseHash();
    const p = PRESETS.find((x) => x.from === s.from && x.to === s.to);
    $("#preset").value = p ? p.id : "custom";
    const custom = !p;
    $("#fromWrap").hidden = $("#toWrap").hidden = !custom;
    $("#from").value = s.from; $("#to").value = s.to;
    const days = Math.round((new Date(s.to) - new Date(s.from)) / 864e5) + 1;
    $("#periodNote").textContent = `Showing ${fmtDate(s.from)} – ${fmtDate(s.to)} (${days} days)` +
      (days < 180 ? " · Short periods may not have enough Advanced rounds on Meadow to rate it." : "");
    $("#resetBtn").disabled = s.from === SEASON.from && s.to === SEASON.to && !s.level;
  }
  function initFilters() {
    $("#preset").innerHTML = PRESETS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join("");
    $("#preset").onchange = (e) => {
      const p = PRESETS.find((x) => x.id === e.target.value);
      const s = parseHash();
      if (p.id === "custom") { $("#fromWrap").hidden = $("#toWrap").hidden = false; $("#from").focus(); return; }
      go(href(s.route, s.id, { from: p.from, to: p.to, page: 0 }));
    };
    const onDate = () => {
      const f = $("#from").value, t = $("#to").value;
      if (!f || !t) return;
      const s = parseHash();
      go(href(s.route, s.id, { from: f <= t ? f : t, to: f <= t ? t : f, page: 0 }));
    };
    $("#from").onchange = onDate; $("#to").onchange = onDate;
    $("#resetBtn").onclick = () => { const s = parseHash(); go(href(s.route, s.id, { from: SEASON.from, to: SEASON.to, level: null, page: 0 })); };
    $("#synthBtn").onclick = () => $("#synthDlg").showModal();
  }

  /* ---------------- tooltip ---------------- */
  function initTooltip() {
    const tip = $("#tip");
    const show = (el, x, y) => {
      tip.innerHTML = el.getAttribute("data-tip"); tip.style.display = "block";
      const r = tip.getBoundingClientRect();
      tip.style.left = Math.min(window.innerWidth - r.width - 8, Math.max(8, x + 14)) + "px";
      tip.style.top = Math.min(window.innerHeight - r.height - 8, Math.max(8, y + 14)) + "px";
    };
    document.addEventListener("pointermove", (e) => {
      const el = e.target.closest && e.target.closest("[data-tip]");
      if (el) show(el, e.clientX, e.clientY); else tip.style.display = "none";
    });
    document.addEventListener("focusin", (e) => {
      const el = e.target.closest && e.target.closest("[data-tip]");
      if (el) { const r = el.getBoundingClientRect(); show(el, r.left, r.bottom); } else tip.style.display = "none";
    });
    document.addEventListener("scroll", () => { tip.style.display = "none"; }, true);
  }

  /* ---------------- chart helpers ---------------- */
  const bandCls = { Easy: "b1", Medium: "b2", Hard: "b3" };
  // charts are drawn at the real container width so text stays 12px
  function chartW() { return Math.max(300, Math.min(900, (main.clientWidth || 760) - 34)); }
  function scale(d0, d1, r0, r1) { return (v) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0); }
  function bandsSvg(bands, x, xmax, y, h, target) {
    return bands.map((b) => {
      const x0 = x(b.min), x1 = x(Math.min(b.max, xmax));
      const isT = b.tier === target;
      return `<rect class="${bandCls[b.tier]}" x="${x0}" y="${y}" width="${Math.max(0, x1 - x0)}" height="${h}"></rect>` +
        (isT ? `<rect class="target" x="${x0 + 0.75}" y="${y + 0.75}" width="${Math.max(0, x1 - x0 - 1.5)}" height="${h - 1.5}" rx="2"></rect>` : "");
    }).join("");
  }
  function bandLabels(bands, x, xmax, y) {
    return bands.map((b) => {
      const x0 = x(b.min), x1 = x(Math.min(b.max, xmax)), cx = (x0 + x1) / 2;
      const rng = b.max > 50 ? `≥ ${num(b.min, 1)}` : `${num(b.min, 1)}–${num(b.max, 1)}`;
      const full = `${b.tier} ${rng}`;
      return `<text x="${cx}" y="${y}" text-anchor="middle">${(x1 - x0) > full.length * 6.6 ? full : b.tier}</text>`;
    }).join("");
  }

  /* ---------------- Level 1: overview ---------------- */
  async function renderOverview(s) {
    crumbs([{ label: "Overview" }]);
    skeleton([60, 90, 260]);
    const d = await rpc("golf_overview", { p_from: s.from, p_to: s.to });
    const courses = d.courses || [];
    const rated = courses.filter((c) => c.course_difficulty !== null);
    const fitting = courses.filter((c) => c.course_fits === true).length;
    const changes = rated.reduce((a, c) => a + (c.changes_needed || 0), 0);
    const holesRated = courses.reduce((a, c) => a + (c.holes_rated || 0), 0);
    const xmax = Math.max(3.2, ...courses.flatMap((c) => (c.holes || []).map((h) => (h.difficulty_index || 0) + 0.1)));

    let headline;
    if (d.scores === 0) headline = "No rounds were played in this period.";
    else if (rated.length < courses.length) headline = `${courses.length - rated.length} of 3 courses can't be rated for this period (too few rounds from some skill level). Widen the period to compare all three.`;
    else {
      const misfits = rated.filter((c) => !c.course_fits).sort((a, b) => a.changes_needed - b.changes_needed);
      const fitNames = rated.filter((c) => c.course_fits).map((c) => `<strong>${esc(c.course_name)}</strong>`);
      headline = fitting === 3 ? "All three courses already play at their intended level — no remodel needed."
        : `<strong>${fitting} of 3 courses</strong> play at their intended level${fitNames.length ? ` (${fitNames.join(", ")})` : ""}. ` +
          `<strong>${changes} hole change${changes === 1 ? "" : "s"}</strong> would make all three fit: ` +
          misfits.map((c, i) => `<strong>${esc(c.course_name)}</strong> needs ${c.changes_needed}${i === 0 && misfits.length > 1 ? " (quickest win)" : ""}`).join(", ") + ".";
    }

    window.GOLF_VIEW = {
      view: "Level 1 overview", period: { from: s.from, to: s.to }, headline: headline.replace(/<[^>]+>/g, ""),
      hole_scores_in_period: d.scores, rounds_in_period: d.rounds, holes_rated: holesRated, tier_bands: d.bands,
      courses: courses.map((c) => ({ course: c.course_name, target_tier: c.target_tier, target_band: [c.target_min, c.target_max],
        course_difficulty: c.course_difficulty, raw_avg_over_par: c.raw_avg_over_par, fits: c.course_fits, changes_needed: c.changes_needed,
        holes_to_change: c.holes_to_change, off_tier_holes: c.off_tier_holes, holes_two_tiers_away: c.holes_two_tiers_away,
        scores_by_level: c.level_mix, rule_checks: fitChecks(c, c.holes || [], c.holes_to_change),
        holes: (c.holes || []).map((h) => ({ hole: h.hole_id, difficulty_index: h.difficulty_index, tier: h.hole_tier, tier_gap: h.tier_gap })) })),
    };
    main.innerHTML = `
      <h1>Course fit overview</h1>
      <p class="headline">${headline}</p>
      <p class="ai-row">${aiBtn("overview", "Why this answer?", "overview conclusion")}</p>
      <div class="tiles" role="list">
        <div class="tile" role="listitem"><div class="k">Courses that fit their level ${termBtn("course_fits", fitting + " of 3")}</div><div class="v">${rated.length ? fitting : "—"} <small>of 3</small></div><div class="n">avg in band, within each course's off-tier limit, none 2 tiers away</div></div>
        <div class="tile" role="listitem"><div class="k">Hole changes needed ${termBtn("changes_needed", changes)}</div><div class="v">${rated.length ? changes : "—"} <small>${changes === 1 ? "hole" : "holes"}</small></div><div class="n">minimum to make every rated course fit</div></div>
        <div class="tile" role="listitem"><div class="k">Holes rated ${termBtn("holes_rated", holesRated + " of 24")}</div><div class="v">${holesRated} <small>of 24</small></div><div class="n">≥ 30 scores per skill level</div></div>
        <div class="tile" role="listitem"><div class="k">Hole scores in period</div><div class="v">${num(d.scores, 0)}</div><div class="n">${num(d.rounds, 0)} rounds</div></div>
      </div>
      <div class="section">
        <div class="section-head"><h2>Each course against its target band</h2>
          <p>Black line = course Difficulty Index (skill-adjusted strokes over par per hole). Dots = its 8 holes. Dashed box = the course's target tier. Click a course to diagnose it.</p></div>
        <div class="legend">${["ok", "off", "must", "na"].map((k) => `<span><i class="sw dot ${STATUS[k].cls}"></i>${STATUS[k].icon} ${STATUS[k].label}</span>`).join("")}</div>
        <div class="cards">${courses.map((c) => courseCard(c, d.bands, xmax, s)).join("")}</div>
      </div>
      <div class="callout">
        <p><strong>Why skill-adjusted?</strong> Beginners mostly play Meadow and advanced players mostly play Canyon, so raw averages mislead:
        ${courses.map((c) => `${esc(c.course_name)} raw ${num(c.raw_avg_over_par)} vs adjusted ${num(c.course_difficulty)}`).join(" · ")}.
        On raw numbers Canyon would look like the easiest course.</p>
      </div>`;
  }
  function courseCard(c, bands, xmax, s) {
    const must = new Set(c.holes_to_change || []);
    const W = 320, x = scale(0, xmax, 8, W - 8);
    const holes = c.holes || [];
    const mix = c.level_mix || {};
    const tot = LEVELS.reduce((a, l) => a + (mix[l] || 0), 0);
    const dots = holes.map((h, i) => {
      if (h.difficulty_index === null) return "";
      const st = holeStatus(h, must);
      const yy = 30 + (i % 2 ? 7 : -7);
      return `<circle class="${STATUS[st].fill} ring" cx="${x(h.difficulty_index)}" cy="${yy}" r="5"
        data-tip="<b>${esc(h.hole_id)} · ${esc(h.hole_tier)}</b>Difficulty ${num(h.difficulty_index)}<br>${STATUS[st].icon} ${STATUS[st].label}"></circle>`;
    }).join("");
    const avg = c.course_difficulty;
    const svg = `<svg viewBox="0 0 ${W} 74" role="img" aria-label="${esc(c.course_name)} difficulty ${num(avg)} on a 0 to ${num(xmax, 1)} scale; target ${esc(c.target_tier)}">
      ${bandsSvg(bands, x, xmax, 14, 34, c.target_tier)}
      ${avg !== null ? `<line class="avgline" x1="${x(avg)}" x2="${x(avg)}" y1="8" y2="54"></line>
        <text class="t-strong" x="${Math.min(W - 30, Math.max(30, x(avg)))}" y="6" text-anchor="middle">${num(avg)}</text>` : ""}
      ${dots}
      ${bandLabels(bands, x, xmax, 68)}
    </svg>`;
    const changeTxt = c.changes_needed === null ? "—" : c.changes_needed === 0 ? "0" : `${c.changes_needed} · ${c.holes_to_change.join(", ")}`;
    return `<a class="card" href="${href("course", c.course_id)}" aria-label="Open ${esc(c.course_name)} diagnostics">
      <h3>${esc(c.course_name)} ${courseStatusChip(c)}</h3>
      <div class="tier">Target: <strong>${esc(c.target_tier)}</strong> (${c.target_max > 50 ? "≥ " + num(c.target_min, 1) : num(c.target_min, 1) + "–" + num(c.target_max, 1)})</div>
      ${avg === null ? `<div class="empty" style="padding:12px 4px"><strong>Insufficient data</strong>${c.holes_rated} of 8 holes rated in this period.</div>` : svg}
      <dl>
        <dt>Difficulty Index</dt><dd>${num(avg)}</dd>
        <dt>Changes needed</dt><dd>${esc(changeTxt)}</dd>
        <dt>Off-tier holes (max ${c.max_off_tier_holes})</dt><dd>${c.course_difficulty === null ? "—" : c.off_tier_holes}</dd>
        <dt>Rounds by level</dt><dd>${tot ? LEVELS.map((l) => l.slice(0, 3) + " " + pct(mix[l] || 0, tot) + "%").join(" · ") : "—"}</dd>
      </dl>
      <div class="cta">Diagnose ${esc(c.course_name)} →</div>
    </a>`;
  }

  /* ---------------- Level 2: course diagnostics ---------------- */
  async function renderCourse(s) {
    crumbs([{ label: "Overview", href: href("overview") }, { label: s.id }]);
    skeleton([60, 300, 300]);
    const d = await rpc("golf_course", { p_course: s.id, p_from: s.from, p_to: s.to });
    if (!d) { crumbs([{ label: "Overview", href: href("overview") }, { label: "Not found" }]); return notFound("Course " + s.id); }
    const c = d.course, holes = d.holes || [];
    crumbs([{ label: "Overview", href: href("overview") }, { label: c.course_name }]);
    const must = new Set(c.holes_to_change || []);
    holes.forEach((h) => { h.status = holeStatus(h, must); });
    const rated = c.course_difficulty !== null;
    const band = c.target_max > 50 ? `≥ ${num(c.target_min, 1)}` : `${num(c.target_min, 1)}–${num(c.target_max, 1)}`;

    window.GOLF_VIEW = {
      view: "Level 2 course diagnostics", period: { from: s.from, to: s.to }, tier_bands: d.bands,
      course: { name: c.course_name, target_tier: c.target_tier, target_band: [c.target_min, c.target_max], target_value: c.target_value,
        course_difficulty: r3(c.course_difficulty), fits: c.course_fits, changes_needed: c.changes_needed, holes_to_change: c.holes_to_change,
        off_tier_holes: c.off_tier_holes, holes_two_tiers_away: c.holes_two_tiers_away, max_off_tier_holes: c.max_off_tier_holes },
      rule_checks: fitChecks(c, holes, c.holes_to_change),
      holes: holes.map((h) => { const dr = topDriver(h, d.feature_stats); return {
        hole: h.hole_id, par: h.par, length_yd: h.length_yd, status: STATUS[h.status].label, difficulty_index: r3(h.difficulty_index), tier: h.hole_tier, tier_gap: h.tier_gap,
        over_par_by_level: { beginner: r3(h.beginner_over_par), intermediate: r3(h.intermediate_over_par), advanced: r3(h.advanced_over_par) }, scores: h.n_scores,
        features: Object.fromEntries(FEATURES.map((f) => [f.key, h[f.key]])),
        main_driver: dr ? { feature: dr.f.label, value: dr.raw, sd_vs_park_avg: Math.round(dr.z * 10) / 10 } : null }; }),
      park_feature_averages: Object.fromEntries(Object.entries(d.feature_stats || {}).map(([k, v]) => [k, { mean: r3(v.mean), sd: r3(v.sd) }])),
    };
    main.innerHTML = `
      <h1>${esc(c.course_name)} <span style="font-weight:400;color:var(--ink-2)">· target ${esc(c.target_tier)} (${band})</span></h1>
      <div class="tiles">
        <div class="tile"><div class="k">Difficulty Index ${termBtn("difficulty_index", num(c.course_difficulty))}</div><div class="v">${num(c.course_difficulty)}</div><div class="n">mean of ${c.holes_rated} rated holes</div></div>
        <div class="tile"><div class="k">Fits its level? ${termBtn("course_fits", c.course_fits)}</div><div class="v" style="font-size:20px;padding-top:6px">${courseStatusChip(c)}</div><div class="n">avg in band · ≤ ${c.max_off_tier_holes} off-tier · none 2 tiers away</div></div>
        <div class="tile"><div class="k">Changes needed ${termBtn("changes_needed", c.changes_needed)}</div><div class="v">${rated ? c.changes_needed : "—"} <small>${c.changes_needed === 1 ? "hole" : "holes"}</small></div><div class="n">${rated && c.changes_needed ? esc(c.holes_to_change.join(", ")) : rated ? "no remodel required" : "not rated"}</div></div>
        <div class="tile"><div class="k">Off-tier holes ${termBtn("off_tier", c.off_tier_holes)}</div><div class="v">${rated ? c.off_tier_holes : "—"} <small>of max ${c.max_off_tier_holes}</small></div><div class="n">${rated ? c.holes_two_tiers_away + " two tiers away" : ""}</div></div>
      </div>
      ${rated ? diagnosis(c, holes, d.feature_stats) : `<div class="section">${insufficient(`Only ${c.holes_rated} of 8 holes are rated in this period.`)}</div>`}
      <p class="ai-row">${aiBtn("course", rated && !c.course_fits ? "Why these holes?" : `Why does ${c.course_name} ${rated ? "fit" : "show no rating"}?`, c.course_name + " diagnosis")}</p>
      ${holeFitStrip(c, holes, d.bands)}
      ${levelGap(holes)}
      ${featureTable(holes, d.feature_stats)}`;
    bindRowLinks();
  }
  function zOf(h, f, stats) { const st = stats[f.key]; return st && st.sd > 0 ? (h[f.key] - st.mean) / st.sd : 0; }
  function topDriver(h, stats) {
    if (h.status !== "must" && h.status !== "off") return null;
    const dir = h.tier_gap > 0 ? 1 : -1;
    let best = null;
    FEATURES.forEach((f) => { const z = zOf(h, f, stats) * dir; if (!best || z > best.z) best = { f, z: z * dir, raw: h[f.key] }; });
    return best;
  }
  function diagnosis(c, holes, stats) {
    const mustH = holes.filter((h) => h.status === "must");
    const offH = holes.filter((h) => h.status === "off");
    const lines = [];
    if (c.course_fits) lines.push(`<p><strong>${esc(c.course_name)} already fits its ${esc(c.target_tier)} target</strong> (${num(c.course_difficulty)}). No remodel needed.</p>`);
    else {
      const avgOk = c.course_difficulty >= c.target_min && c.course_difficulty < c.target_max;
      lines.push(`<p><strong>${esc(c.course_name)} needs ${c.changes_needed} hole change${c.changes_needed === 1 ? "" : "s"}.</strong> ` +
        (avgOk ? `Its average (${num(c.course_difficulty)}) is inside the ${esc(c.target_tier)} band, but individual holes break the variety rule.`
               : `Its average (${num(c.course_difficulty)}) is ${c.course_difficulty < c.target_min ? "below" : "above"} the ${esc(c.target_tier)} band.`) + `</p>`);
      mustH.forEach((h) => {
        const dr = topDriver(h, stats);
        lines.push(`<p>✕ <a href="${href("hole", h.hole_id)}"><strong>${esc(h.hole_id)}</strong></a> plays <strong>${esc(h.hole_tier)}</strong> (${num(h.difficulty_index)}; beginners ${signed(h.beginner_over_par)} over par)` +
          (dr ? ` — biggest outlier: ${esc(dr.f.label.toLowerCase())} ${num(dr.raw, dr.f.dp)}${/^[%°]/.test(dr.f.unit) ? "" : " "}${dr.f.unit} (${signed(dr.z, 1)} SD vs the park average).` : ".") + `</p>`);
      });
    }
    offH.forEach((h) => lines.push(`<p>▲ <a href="${href("hole", h.hole_id)}">${esc(h.hole_id)}</a> plays ${esc(h.hole_tier)} (${num(h.difficulty_index)}) — allowed as one of up to ${c.max_off_tier_holes} off-tier holes.</p>`));
    return `<div class="callout ${c.course_fits ? "good" : "crit"}">${lines.join("")}</div>`;
  }
  function holeFitStrip(c, holes, bands) {
    const xmax = Math.max(3.2, ...holes.map((h) => (h.difficulty_index || 0) + 0.15));
    const W = chartW(), narrow = W < 520, L = narrow ? 92 : 132, R = narrow ? 44 : 70, rowH = 34, top = 22;
    const x = scale(0, xmax, L, W - R);
    const H = top + rowH * holes.length + 24;
    const ticks = [0, 0.5, 1, 1.5, 2, 2.5, 3].filter((t) => t <= xmax);
    const rows = holes.map((h, i) => {
      const y = top + i * rowH, cy = y + rowH / 2, st = STATUS[h.status];
      const tip = `<b>${esc(h.hole_id)} · hole ${h.hole_number} · par ${h.par}</b>Difficulty ${num(h.difficulty_index)} → ${esc(h.hole_tier || "not rated")}<br>${st.icon} ${st.label}<br>Scores: ${num(h.n_scores, 0)}`;
      return `<g class="row" tabindex="0" role="link" data-href="${href("hole", h.hole_id)}" aria-label="${esc(h.hole_id)}: difficulty ${num(h.difficulty_index)}, ${st.label}. Open hole detail.">
        <rect class="row-hit" x="0" y="${y + 1}" width="${W}" height="${rowH - 2}" rx="6"></rect>
        <text class="t-ink" x="8" y="${cy + 4}">${esc(h.hole_id)} <tspan fill="var(--muted)">· par ${h.par}</tspan></text>
        ${h.difficulty_index !== null ? `<circle class="${st.fill} ring" cx="${x(h.difficulty_index)}" cy="${cy}" r="7" data-tip="${esc(tip)}"></circle>
          <text class="t-ink" x="${W - R + 8}" y="${cy + 4}">${num(h.difficulty_index)}</text>`
          : `<text x="${x(0.1)}" y="${cy + 4}">Insufficient data</text>`}
      </g>`;
    }).join("");
    const avg = c.course_difficulty;
    const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Difficulty Index for each hole of ${esc(c.course_name)} against tier bands">
      ${bandsSvg(bands, x, xmax, top, rowH * holes.length, c.target_tier)}
      ${ticks.map((t) => `<line class="grid" x1="${x(t)}" x2="${x(t)}" y1="${top}" y2="${top + rowH * holes.length}"></line><text x="${x(t)}" y="${H - 6}" text-anchor="middle">${t}</text>`).join("")}
      ${bandLabels(bands, x, xmax, 14)}
      ${avg !== null ? `<line class="avgline" stroke-dasharray="5 4" x1="${x(avg)}" x2="${x(avg)}" y1="${top - 4}" y2="${top + rowH * holes.length + 4}"></line>` : ""}
      ${rows}
    </svg>`;
    return `<section class="section" aria-labelledby="v1">
      <div class="section-head"><h2 id="v1">1 · Which holes break the rules?</h2>
        <p>Each hole's Difficulty Index against the tier bands. Dashed box = ${esc(c.target_tier)} target; dashed line = course average (${num(avg)}). Click a hole for detail.</p></div>
      <div class="legend">${["ok", "off", "must", "na"].map((k) => `<span><i class="sw dot ${STATUS[k].cls}"></i>${STATUS[k].icon} ${STATUS[k].label}</span>`).join("")}</div>
      ${svg}
      <details class="tableview"><summary>Show as table</summary><div class="tscroll"><table>
        <thead><tr><th>Hole</th><th class="num">Difficulty</th><th>Tier</th><th>Status</th><th class="num">Scores</th></tr></thead>
        <tbody>${holes.map((h) => `<tr><td>${esc(h.hole_id)}</td><td class="num">${num(h.difficulty_index)}</td><td>${esc(h.hole_tier || "—")}</td><td>${chip(h.status)}</td><td class="num">${num(h.n_scores, 0)}</td></tr>`).join("")}</tbody>
      </table></div></details>
    </section>`;
  }
  function levelGap(holes) {
    const vals = holes.flatMap((h) => [h.beginner_over_par, h.intermediate_over_par, h.advanced_over_par]).filter((v) => v !== null);
    if (!vals.length) return `<section class="section"><h2>2 · Who struggles where?</h2>${insufficient()}</section>`;
    const lo = Math.min(0, ...vals), hi = Math.max(...vals) + 0.3;
    const W = chartW(), narrow = W < 520, L = narrow ? 48 : 132, R = narrow ? 50 : 70, rowH = 30, top = 8;
    const x = scale(lo, hi, L, W - R);
    const H = top + rowH * holes.length + 24;
    const ticks = []; for (let t = Math.ceil(lo); t <= hi; t += 1) ticks.push(t);
    const keys = [["Beginner", "beginner_over_par"], ["Intermediate", "intermediate_over_par"], ["Advanced", "advanced_over_par"]];
    const rows = holes.map((h, i) => {
      const cy = top + i * rowH + rowH / 2;
      const pts = keys.filter(([, k]) => h[k] !== null && h[k] !== undefined);
      const xs = pts.map(([, k]) => x(h[k]));
      const gap = (h.beginner_over_par ?? NaN) - (h.advanced_over_par ?? NaN);
      return `<g class="row" tabindex="0" role="link" data-href="${href("hole", h.hole_id)}" aria-label="${esc(h.hole_id)}: ${pts.map(([l, k]) => `${l} ${signed(h[k])}`).join(", ")}">
        <rect class="row-hit" x="0" y="${cy - rowH / 2 + 1}" width="${W}" height="${rowH - 2}" rx="6"></rect>
        <text class="t-ink" x="8" y="${cy + 4}">${esc(h.hole_id)}</text>
        ${xs.length > 1 ? `<line class="span" x1="${Math.min(...xs)}" x2="${Math.max(...xs)}" y1="${cy}" y2="${cy}"></line>` : ""}
        ${pts.map(([l, k]) => `<circle class="f-${l.toLowerCase()} ring" cx="${x(h[k])}" cy="${cy}" r="6"
            data-tip="<b>${esc(h.hole_id)} · ${l}</b>${signed(h[k])} strokes over par"></circle>`).join("")}
        <text x="${W - R + 8}" y="${cy + 4}">${Number.isNaN(gap) ? "—" : "Δ " + num(gap, 1)}</text>
      </g>`;
    }).join("");
    const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Average strokes over par by skill level for each hole">
      ${ticks.map((t) => `<line class="grid" x1="${x(t)}" x2="${x(t)}" y1="${top}" y2="${top + rowH * holes.length}"></line><text x="${x(t)}" y="${H - 6}" text-anchor="middle">${t > 0 ? "+" + t : t}</text>`).join("")}
      ${rows}
    </svg>`;
    return `<section class="section" aria-labelledby="v2">
      <div class="section-head"><h2 id="v2">2 · Who struggles where? ${termBtn("level_gap", "")}</h2>
        <p>Average strokes over par for each skill level. A long spread (Δ = Beginner − Advanced) means the hole punishes beginners far more than experts — a sign that one feature, not overall length, drives the difficulty.</p></div>
      <div class="legend">${LEVELS.map((l) => `<span><i class="sw dot f-${l.toLowerCase()}"></i>${l}</span>`).join("")}</div>
      ${svg}
      <details class="tableview"><summary>Show as table</summary><div class="tscroll"><table>
        <thead><tr><th>Hole</th>${LEVELS.map((l) => `<th class="num">${l}</th>`).join("")}<th class="num">Δ Beg − Adv</th></tr></thead>
        <tbody>${holes.map((h) => `<tr><td>${esc(h.hole_id)}</td><td class="num">${signed(h.beginner_over_par)}</td><td class="num">${signed(h.intermediate_over_par)}</td><td class="num">${signed(h.advanced_over_par)}</td><td class="num">${num((h.beginner_over_par ?? NaN) - (h.advanced_over_par ?? NaN), 2)}</td></tr>`).join("")}</tbody>
      </table></div></details>
    </section>`;
  }
  function zStyle(z) {
    const a = Math.min(Math.abs(z), 2.5) / 2.5 * 0.45;
    if (Math.abs(z) < 0.5) return "";
    return `background: rgba(var(${z > 0 ? "--hot" : "--cold"}), ${a.toFixed(2)})`;
  }
  function featureTable(holes, stats) {
    return `<section class="section" aria-labelledby="v3">
      <div class="section-head"><h2 id="v3">3 · Which features make each hole hard or easy?</h2>
        <p>Hole design features. Shading compares each value with the average of all 24 park holes: <span style="background:rgba(var(--hot),.4);padding:0 4px;border-radius:3px">harder side</span> /
        <span style="background:rgba(var(--cold),.4);padding:0 4px;border-radius:3px">easier side</span>, stronger = further from average. "Main driver" names the biggest outlier for holes off their tier.</p></div>
      <div class="tscroll"><table>
        <thead><tr><th>Hole</th><th>Status</th>${FEATURES.map((f) => `<th class="num">${f.label}<span class="sub2">${f.unit}</span></th>`).join("")}<th>Main driver ${termBtn("main_driver", "")}</th></tr></thead>
        <tbody>${holes.map((h) => {
          const dr = topDriver(h, stats);
          return `<tr class="link" data-href="${href("hole", h.hole_id)}" tabindex="0">
            <td><a href="${href("hole", h.hole_id)}">${esc(h.hole_id)}</a><span class="sub2">par ${h.par} · ${h.length_yd} yd</span></td>
            <td>${chip(h.status)}</td>
            ${FEATURES.map((f) => { const z = zOf(h, f, stats); return `<td class="num zcell" style="${zStyle(z)}" title="${signed(z, 1)} SD vs park average">${num(h[f.key], f.dp)}</td>`; }).join("")}
            <td>${dr ? `${esc(dr.f.label)} <span class="sub2">${signed(dr.z, 1)} SD</span>` : "—"}</td></tr>`;
        }).join("")}</tbody>
      </table></div>
    </section>`;
  }
  function bindRowLinks() {
    main.querySelectorAll("[data-href]").forEach((el) => {
      el.addEventListener("click", (e) => { if (e.target.closest("a")) return; go(el.getAttribute("data-href")); });
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(el.getAttribute("data-href")); } });
    });
  }

  /* ---------------- Level 3: hole detail ---------------- */
  async function renderHole(s) {
    crumbs([{ label: "Overview", href: href("overview") }, { label: s.id }]);
    skeleton([180, 220, 360]);
    const [d, r] = await Promise.all([
      rpc("golf_hole", { p_hole: s.id, p_from: s.from, p_to: s.to }),
      rpc("golf_hole_rounds", { p_hole: s.id, p_from: s.from, p_to: s.to, p_level: s.level, p_limit: 25, p_offset: s.page * 25 }),
    ]);
    if (!d) { crumbs([{ label: "Overview", href: href("overview") }, { label: "Not found" }]); return notFound("Hole " + s.id); }
    const h = d.hole, c = d.course, df = d.difficulty || {};
    crumbs([{ label: "Overview", href: href("overview") }, { label: c.course_name, href: href("course", c.course_id) }, { label: `${h.hole_id} · hole ${h.hole_number}` }]);
    const st = df.difficulty_index === null || df.difficulty_index === undefined ? "na" : d.must_change ? "must" : df.tier_gap !== 0 ? "off" : "ok";
    const band = c.target_max > 50 ? `≥ ${num(c.target_min, 1)}` : `${num(c.target_min, 1)}–${num(c.target_max, 1)}`;
    const water = [...(d.lakes || []).map((l) => `${esc(l.lake_name)}: ${num(l.route_coverage_pct, 0)}% of route, ${num(l.max_depth_m, 1)} m deep`),
                   ...(d.rivers || []).map((rv) => `${esc(rv.river_name)}: ${num(rv.length_in_hole_m, 0)} m${rv.crosses_fairway ? ", crosses fairway" : ""}`)];
    const traps = d.traps || [];

    window.GOLF_VIEW = {
      view: "Level 3 hole detail", period: { from: s.from, to: s.to }, records_level_filter: s.level || "All levels",
      hole: { id: h.hole_id, course: c.course_name, number: h.hole_number, par: h.par, length_yd: h.length_yd, elevation_change_ft: h.elevation_change_ft,
        green_slope_pct: h.green_slope_pct, dogleg_angle_deg: h.dogleg_angle_deg, fairway_width_yd: h.fairway_width_yd, bunker_count: h.bunker_count,
        bunker_area_sqm: h.bunker_area_sqm, lake_coverage_pct: h.lake_coverage_pct, river_length_m: h.river_length_m, river_crossings: h.river_crossings,
        lakes: d.lakes, rivers: d.rivers },
      course_target: { tier: c.target_tier, band: [c.target_min, c.target_max] }, tier_bands: d.bands,
      result: { status: STATUS[st].label, difficulty_index: r3(df.difficulty_index), tier: df.hole_tier, tier_gap: df.tier_gap, on_remodel_list: !!d.must_change,
        raw_avg_over_par: r3(df.raw_avg_over_par), scores: df.n_scores, levels_with_30_plus_scores: df.levels_eligible },
      by_level: (d.levels || []).map((l) => ({ level: l.level, scores: l.n, avg_over_par: l.avg_over_par, avg_putts: l.avg_putts, penalties_per_hole: l.penalty_per_hole,
        sand_shots_per_hole: l.sand_per_hole, gir_pct: l.gir_pct, fairway_pct: l.fairway_pct, score_distribution: l.dist })),
    };
    main.innerHTML = `
      <h1>${esc(h.hole_id)} · ${esc(c.course_name)} hole ${h.hole_number} <span style="font-weight:400;color:var(--ink-2)">· par ${h.par} · ${h.length_yd} yd</span></h1>
      <div class="hole-top">
        <section class="section" style="margin-top:8px">
          <div class="k sub" style="margin:0">Difficulty Index (skill-adjusted) ${termBtn("difficulty_index", num(df.difficulty_index))}</div>
          <div class="big">${num(df.difficulty_index)}</div>
          <p style="margin:6px 0">${chip(st)} Plays <strong>${esc(df.hole_tier || "—")}</strong> on a course targeting <strong>${esc(c.target_tier)}</strong> (${band}).</p>
          ${st === "must" ? `<div class="callout crit"><p><strong>This hole is on the remodel list.</strong> ${df.tier_gap > 0 ? "It plays harder" : "It plays easier"} than its course allows. Check the features on the right and the beginner gap below.</p></div>`
            : st === "off" ? `<div class="callout warn"><p>Off its course tier, but allowed within its course's off-tier limit.</p></div>`
            : st === "na" ? `<div class="callout"><p>Not enough scores from every skill level in this period to rate this hole.</p></div>`
            : `<div class="callout good"><p>Plays at its course's intended level.</p></div>`}
          <p class="sub" style="margin-top:8px">Raw average ${signed(df.raw_avg_over_par)} over par from ${num(df.n_scores, 0)} scores.</p>
          <p class="ai-row">${aiBtn("hole", `Why is ${h.hole_id} rated ${df.hole_tier || "this way"}?`, h.hole_id + " rating")}</p>
        </section>
        <section class="section" style="margin-top:8px" aria-labelledby="featT">
          <h2 id="featT">Hole features</h2>
          <dl class="facts">
            <div><dt>Elevation tee → green</dt><dd>${signed(h.elevation_change_ft, 0)} ft</dd></div>
            <div><dt>Green slope</dt><dd>${num(h.green_slope_pct, 1)}%</dd></div>
            <div><dt>Dogleg</dt><dd>${num(h.dogleg_angle_deg, 0)}°</dd></div>
            <div><dt>Fairway width</dt><dd>${h.fairway_width_yd === null ? "— (par 3)" : num(h.fairway_width_yd, 0) + " yd"}</dd></div>
            <div><dt>Sand traps</dt><dd>${traps.length} · ${num(h.bunker_area_sqm, 0)} m²</dd></div>
            <div><dt>Water</dt><dd>${water.length ? "" : "none"}</dd></div>
          </dl>
          ${water.length ? `<ul class="sub" style="margin:6px 0 0 18px;padding:0">${water.map((w) => `<li>${w}</li>`).join("")}</ul>` : ""}
          ${traps.length ? `<p class="sub" style="margin:8px 0 0">Traps: ${traps.map((t) => `${esc(t.trap_id)} ${esc(t.trap_type)} ${t.area_sqm} m²`).join(" · ")}</p>` : ""}
        </section>
      </div>
      ${distribution(d.levels || [])}
      ${roundsTable(r, s, h)}`;
    bindHoleControls(s);
  }
  function distribution(levels) {
    const any = levels.some((l) => l.n > 0);
    if (!any) return `<section class="section"><h2>Score distribution by skill level</h2>${insufficient()}</section>`;
    const W = chartW(), narrow = W < 520, L = narrow ? 90 : 120, R = narrow ? 8 : 150, rowH = narrow ? 50 : 40, top = 6, gap = 2;
    const x = scale(0, 100, L, W - R);
    const H = top + rowH * levels.length;
    const rows = levels.map((l, i) => {
      const y = top + i * rowH + (narrow ? 4 : 8), h = narrow ? 24 : rowH - 16;
      let acc = 0;
      const segs = BUCKETS.map((b, j) => {
        const n = l.dist[b.key] || 0, p = l.n ? (100 * n) / l.n : 0;
        const x0 = x(acc), w = Math.max(0, x(acc + p) - x0 - gap);
        acc += p;
        if (!n) return "";
        return `<rect class="d${j}" x="${x0}" y="${y}" width="${w}" height="${h}" rx="3"
          data-tip="<b>${esc(l.level)} · ${esc(b.label)}</b>${num(n, 0)} of ${num(l.n, 0)} scores (${num(p, 1)}%)"></rect>`;
      }).join("");
      return `<text class="t-ink" x="8" y="${y + h / 2 + 4}">${esc(l.level)}</text>${l.n ? segs : `<text x="${L}" y="${y + h / 2 + 4}">no scores</text>`}
        ${narrow ? `<text x="8" y="${y + h / 2 + 18}" style="font-size:11px">${l.n ? `${signed(l.avg_over_par)} · n=${num(l.n, 0)}` : ""}</text>`
          : `<text x="${W - R + 10}" y="${y + h / 2 + 4}">${l.n ? `${signed(l.avg_over_par)} avg · n=${num(l.n, 0)}` : ""}</text>`}`;
    }).join("");
    const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of scores by result for each skill level">${rows}</svg>`;
    return `<section class="section" aria-labelledby="distT">
      <div class="section-head"><h2 id="distT">Score distribution by skill level</h2><p>Share of scores per result on this hole; shades step from best (left) to worst (right). n = number of scores in the period (index needs ≥ 30 per level).</p></div>
      <div class="legend">${BUCKETS.map((b, j) => `<span><i class="sw d${j}"></i>${b.label}</span>`).join("")}</div>
      ${svg}
      <div class="tscroll" style="margin-top:10px"><table>
        <thead><tr><th>Level</th><th class="num">Scores</th><th class="num">Avg over par</th><th class="num">Putts</th><th class="num">Penalties / hole</th><th class="num">Sand shots / hole</th><th class="num">GIR %</th><th class="num">Fairway %</th></tr></thead>
        <tbody>${levels.map((l) => `<tr><td>${esc(l.level)}${l.n < 30 ? ' <span class="chip s-na"><i>?</i>n &lt; 30</span>' : ""}</td><td class="num">${num(l.n, 0)}</td><td class="num">${signed(l.avg_over_par)}</td><td class="num">${num(l.avg_putts)}</td><td class="num">${num(l.penalty_per_hole)}</td><td class="num">${num(l.sand_per_hole)}</td><td class="num">${num(l.gir_pct, 1)}</td><td class="num">${l.fairway_pct === null ? "— (par 3)" : num(l.fairway_pct, 1)}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>`;
  }
  function roundsTable(r, s, h) {
    const total = r.total || 0, pages = Math.max(1, Math.ceil(total / 25));
    const page = Math.min(s.page, pages - 1);
    return `<section class="section" aria-labelledby="recT">
      <div class="section-head"><h2 id="recT">Supporting records · every score on ${esc(h.hole_id)}</h2>
        <p>${num(total, 0)} hole scores${s.level ? " from " + esc(s.level) + " players" : ""} in this period, newest first. Synthetic players.</p></div>
      <div class="seg" role="group" aria-label="Filter records by skill level">
        ${[null, ...LEVELS].map((l) => `<button type="button" data-level="${l || ""}" aria-pressed="${(s.level || null) === l}">${l || "All levels"}</button>`).join("")}
      </div>
      ${total === 0 ? `<div class="empty"><strong>No scores match</strong>Try another skill level or a wider period.</div>` : `
      <div class="tscroll" style="margin-top:10px"><table>
        <thead><tr><th>Date</th><th>Player</th><th>Level</th><th class="num">Hcp</th><th class="num">Strokes</th><th class="num">vs par</th><th class="num">Putts</th><th class="num">Penalties</th><th class="num">Sand</th><th>Fairway</th><th>GIR</th><th class="num">Wind mph</th><th>Round</th></tr></thead>
        <tbody>${r.rows.map((x) => `<tr><td>${fmtDate(x.round_date)}<span class="sub2">${esc(String(x.tee_time).slice(0, 5))}</span></td><td>${esc(x.player_name)}<span class="sub2">${esc(x.player_id)}</span></td><td>${esc(x.level)}</td>
          <td class="num">${num(x.handicap_index, 1)}</td><td class="num">${x.strokes}</td><td class="num"><strong>${signed(x.over_par, 0)}</strong></td><td class="num">${x.putts}</td><td class="num">${x.penalty_strokes}</td><td class="num">${x.sand_shots}</td>
          <td>${x.fairway_hit === null ? "—" : x.fairway_hit ? "Hit" : "Missed"}</td><td>${x.green_in_regulation ? "Yes" : "No"}</td><td class="num">${num(x.wind_mph, 1)}</td><td>${esc(x.round_id)}</td></tr>`).join("")}</tbody>
      </table></div>
      <div class="pager"><span>Page ${page + 1} of ${pages}</span>
        <button type="button" id="prevPg" ${page <= 0 ? "disabled" : ""}>← Newer</button>
        <button type="button" id="nextPg" ${page >= pages - 1 ? "disabled" : ""}>Older →</button></div>`}
    </section>`;
  }
  function bindHoleControls(s) {
    main.querySelectorAll("[data-level]").forEach((b) => b.onclick = () => go(href("hole", s.id, { level: b.dataset.level || null, page: 0 })));
    const p = $("#prevPg"), n = $("#nextPg");
    if (p) p.onclick = () => go(href("hole", s.id, { page: Math.max(0, s.page - 1) }));
    if (n) n.onclick = () => go(href("hole", s.id, { page: s.page + 1 }));
  }

  /* ---------------- render loop ---------------- */
  let seq = 0;
  async function render() {
    const s = parseHash(), my = ++seq;
    syncFilters();
    $("#tip").style.display = "none";
    try {
      if (s.route === "course") await renderCourse(s);
      else if (s.route === "hole") await renderHole(s);
      else await renderOverview(s);
      if (my === seq) document.title = `${s.route === "overview" ? "Overview" : s.id} · Pinecrest Remodel Planner`;
    } catch (e) {
      if (my === seq) showError(e, render);
    }
  }
  initFilters();
  initTooltip();
  let lastW = window.innerWidth, rt;
  window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (Math.abs(window.innerWidth - lastW) > 40) { lastW = window.innerWidth; render(); } }, 250); });
  window.addEventListener("hashchange", () => { render(); main.focus({ preventScroll: true }); window.scrollTo(0, 0); });
  render();
})();
