/* "Check against project guide" panel on the hole page (Level 3).
   Sends the selected hole record to this app's server route /api/guide-check; the server forwards it to the
   n8n AI Agent, which reads guide/hole-review-guide.md with its read tool and returns rule ID, result and evidence.
   app.js publishes the current screen in window.GOLF_VIEW; this file only reads it. */
(() => {
  "use strict";
  const main = document.getElementById("main");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nz = (v) => (v === undefined ? null : v);

  function selectionFromView(v) {
    const h = v.hole || {}, r = v.result || {}, lv = v.by_level || [];
    return {
      record_type: "hole",
      hole_id: nz(h.id), course: nz(h.course), course_target_tier: nz((v.course_target || {}).tier),
      par: nz(h.par), length_yd: nz(h.length_yd),
      period_from: nz((v.period || {}).from), period_to: nz((v.period || {}).to),
      difficulty_index: nz(r.difficulty_index), hole_tier: nz(r.tier), tier_gap: nz(r.tier_gap), status: nz(r.status),
      scores_total: nz(r.scores),
      scores_by_level: Object.fromEntries(lv.map((l) => [l.level, l.scores])),
      avg_over_par_by_level: Object.fromEntries(lv.map((l) => [l.level, l.avg_over_par])),
      green_slope_pct: nz(h.green_slope_pct), elevation_change_ft: nz(h.elevation_change_ft),
      bunker_count: nz(h.bunker_count), last_renovated_year: nz(h.last_renovated_year), bunker_area_sqm: nz(h.bunker_area_sqm),
      lake_coverage_pct: nz(h.lake_coverage_pct), river_length_m: nz(h.river_length_m),
      dogleg_angle_deg: nz(h.dogleg_angle_deg), fairway_width_yd: nz(h.fairway_width_yd),
    };
  }

  const SHOWN = ["hole_id", "course_target_tier", "difficulty_index", "hole_tier", "green_slope_pct",
                 "elevation_change_ft", "bunker_count", "last_renovated_year", "lake_coverage_pct", "period_from", "period_to"];
  const fmt = (v) => (v === null || v === undefined || v === "" ? '<span class="gc-missing">missing</span>' : esc(typeof v === "object" ? JSON.stringify(v) : v));

  function panelHtml(sel) {
    return `<section class="section gc" id="guideCheck" aria-labelledby="gcTitle">
      <div class="section-head"><h2 id="gcTitle">Check against project guide</h2>
        <p>Sends this hole's record to the n8n AI agent. On every run the agent reads the
        <a href="guide/hole-review-guide.md" target="_blank" rel="noopener">project guide</a> with its read tool and applies the guide's named rules. n8n routes the status (ready or needs_info), saves the result in Supabase and returns its id; the app then reads that saved row.</p></div>
      <div class="gc-grid">
        <div>
          <h3 class="gc-h">Selection sent <span class="sub2">${esc(sel.hole_id)} · ${esc(sel.period_from)} – ${esc(sel.period_to)}</span></h3>
          <table class="gc-sel"><tbody>${SHOWN.map((k) => `<tr><th>${esc(k)}</th><td>${fmt(sel[k])}</td></tr>`).join("")}</tbody></table>
          <p class="sub2">Plus par, length, tier gap, status, score counts and averages per level. Fields the app doesn't track are not sent.</p>
        </div>
        <div>
          <h3 class="gc-h">Guide result</h3>
          <button type="button" id="gcBtn">Check against project guide</button>
          <div id="gcOut" class="gc-out" role="status" aria-live="polite"><p class="sub2">Not checked yet. A check takes about 5–20 seconds.</p></div>
          <div id="gcSaved"></div>
        </div>
      </div>
    </section>`;
  }

  function badge(result) {
    const r = String(result).toLowerCase();
    const good = r === "complete" || r === "none" || r === "pass";
    return `<span class="gc-res ${good ? "is-good" : "is-bad"}">${good ? "✓" : "✕"} ${esc(result)}</span>`;
  }

  function show(html) { const o = document.getElementById("gcOut"); if (o) o.innerHTML = html; }

  // AG3: one request id per check. A retry after an error or timeout reuses it, so n8n can't save the same check twice.
  let pending = null;   // { key, id } until a check is confirmed saved
  const newId = () => (crypto.randomUUID ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

  async function runCheck() {
    const v = window.GOLF_VIEW;
    if (!v || v.view !== "Level 3 hole detail") return;
    const sel = selectionFromView(v), btn = document.getElementById("gcBtn");
    const key = JSON.stringify(sel);
    if (!pending || pending.key !== key) pending = { key, id: newId() };
    const requestId = pending.id;
    btn.disabled = true; btn.textContent = "Checking…";
    show(`<p class="ai-wait">The agent is reading the guide and applying its rules to ${esc(sel.hole_id)}…</p>`);
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 65000);
    try {
      const res = await fetch("/api/guide-check", { method: "POST", signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ selection: sel, request_id: requestId }) });
      let d = null;
      try { d = await res.json(); } catch { /* not JSON */ }
      const sec = d && d.latency_ms != null ? (d.latency_ms < 1000 ? d.latency_ms + " ms" : (d.latency_ms / 1000).toFixed(1) + " s") : "";
      if (res.ok && d && d.ok && d.unavailable) {
        show(`<div class="conn-result is-err"><p class="conn-title">Assessment unavailable</p><p>${esc(d.reason)}</p>
          <p class="conn-hint">The agent could not read the guide on this run. Check the read tool's output in n8n → Executions.</p></div>`);
      } else if (res.ok && d && d.ok && d.legacy) {
        show(`<p class="gc-meta">Guide version ${esc(d.guide_version)} · ${sec} · <strong>not saved</strong>: the n8n workflow is still the previous version (no routing or save).</p>` +
          d.results.map((r) => `<div class="gc-rule"><span class="gc-id">${esc(r.rule_id)}</span>${badge(r.result)}<p>${esc(r.evidence)}</p></div>`).join(""));
      } else if (res.ok && d && d.ok) {
        pending = null;   // confirmed saved: the next click is a new check
        show(`<p class="gc-meta">${d.duplicate ? "Already saved for this request (not saved again)" : "Saved by n8n"} in ${sec} · branch <strong>${esc(d.branch || d.status)}</strong> · id <code>${esc(d.saved_id)}</code></p>
          <p class="ai-wait">Reading the saved row from Supabase…</p>`);
        setResultParam(d.saved_id);
        await openSaved(d.saved_id);
      } else if (d && d.error) {
        show(`<div class="conn-result is-err"><p class="conn-title">✕ ${esc(d.error)}</p>${d.hint ? `<p class="conn-hint"><strong>How to fix:</strong> ${esc(d.hint)}</p>` : ""}</div>`);
      } else {
        show(`<div class="conn-result is-err"><p class="conn-title">✕ The app's server answered with HTTP ${res.status}.</p></div>`);
      }
    } catch (e) {
      show(`<div class="conn-result is-err"><p class="conn-title">✕ ${e.name === "AbortError" ? "No answer after 65 seconds." : "Couldn't reach the app's server."}</p></div>`);
    } finally {
      clearTimeout(timer); btn.disabled = false; btn.textContent = "Check against project guide";
    }
  }

  const when = (t) => (t ? new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "medium" }) : "");
  function setResultParam(id) {
    const u = new URL(location.href);
    if (id) u.searchParams.set("result", id); else u.searchParams.delete("result");
    history.replaceState(null, "", u.pathname + u.search + u.hash);
  }
  function rowHtml(r) {
    const ok = r.status === "ready";
    return `<div class="gc-saved ${ok ? "is-good" : "is-bad"}">
      <p class="gc-meta">Saved result read from Supabase · ${r.record_kind === "final" ? "final record" : "draft"} · ${esc(when(r.created_at))}</p>
      <div class="gc-rule"><span class="gc-id">${esc(r.rule_id)}</span><span class="gc-res ${ok ? "is-good" : "is-bad"}">${ok ? "✓" : "?"} ${esc(r.status)}</span>
        <p>${esc(r.reason)}</p>${r.question ? `<p><strong>Question:</strong> ${esc(r.question)}</p>` : ""}</div>
      <p class="sub2">Hole ${esc(r.source_record_id)} · guide ${esc(r.guide_version || "?")} · id <code>${esc(r.result_id)}</code> ·
        <a href="${esc("?result=" + r.result_id + "#/hole/" + r.source_record_id)}">link to reopen</a></p></div>`;
  }
  async function openSaved(id) {
    try {
      const r = await fetch(`/api/guide-result?id=${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } });
      const d = await r.json();
      show(d.ok ? rowHtml(d.result) : `<div class="conn-result is-err"><p class="conn-title">✕ ${esc(d.error || "Couldn't read the saved result.")}</p></div>`);
    } catch { show(`<div class="conn-result is-err"><p class="conn-title">✕ Couldn't read the saved result.</p></div>`); }
    listSaved();
  }
  async function listSaved() {
    const v = window.GOLF_VIEW, box = document.getElementById("gcSaved");
    if (!box || !v || !v.hole) return;
    try {
      const r = await fetch(`/api/guide-result?hole=${encodeURIComponent(v.hole.id)}`, { headers: { Accept: "application/json" } });
      const d = await r.json();
      if (!d.ok || !d.results.length) { box.innerHTML = `<p class="sub2">No saved results for this hole yet.</p>`; return; }
      box.innerHTML = `<h3 class="gc-h">Saved results for ${esc(v.hole.id)} (Supabase)</h3><table class="gc-sel"><tbody>${d.results.map((x) =>
        `<tr><th>${esc(when(x.created_at))}</th><td>${esc(x.status)} · ${esc(x.rule_id)}</td><td><button type="button" class="btn-ghost gc-open" data-id="${esc(x.result_id)}">Open</button></td></tr>`).join("")}</tbody></table>`;
      box.querySelectorAll(".gc-open").forEach((b) => b.addEventListener("click", () => { setResultParam(b.dataset.id); openSaved(b.dataset.id); }));
    } catch { /* list is optional */ }
  }

  // add the panel whenever app.js finishes drawing a hole page
  new MutationObserver(() => {
    const v = window.GOLF_VIEW, top = main.querySelector(".hole-top");
    if (!v || v.view !== "Level 3 hole detail" || !top || document.getElementById("guideCheck")) return;
    top.insertAdjacentHTML("afterend", panelHtml(selectionFromView(v)));
    document.getElementById("gcBtn").addEventListener("click", runCheck);
    const saved = new URLSearchParams(location.search).get("result");
    if (saved) openSaved(saved); else listSaved();
  }).observe(main, { childList: true });
})();
