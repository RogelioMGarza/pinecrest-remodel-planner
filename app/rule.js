/* "Course rule · allowed off-tier holes" on the course page (Level 2).
   Reads the stored golf.dim_course.max_off_tier_holes for this course through /api/course-rule, predicts the effect of
   a new value from the holes on screen, and saves one reviewed change. The server route holds the Supabase secret key
   and the access-phrase check; the database function validates the value, rejects stale edits (revision number),
   logs old/new value + reason, and ignores a repeated request marker. */
(() => {
  "use strict";
  const main = document.getElementById("main");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n2 = (v) => (v === null || v === undefined ? "n/a" : Number(v).toFixed(2));
  const when = (t) => (t ? new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "never");
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

  let rule = null, readAt = null, cfg = null, requestId = null, lastFp = null;
  const KEY = "pinecrest.ruleSaved";
  let afterSave = null;     // { result, predicted, before, requestId } carried across the reload that follows a save

  const courseId = () => (location.hash.match(/#\/course\/([^?]+)/) || [])[1];

  // Same rules as golf.kpi_course_fit / golf.course_changes_needed, applied to the holes on screen.
  function predict(v, limit) {
    const c = v.course, holes = (v.holes || []).filter((h) => h.difficulty_index !== null);
    const [lo, hi] = c.target_band;
    const avg = c.course_difficulty;
    const two = holes.filter((h) => Math.abs(h.tier_gap) >= 2);
    const off = holes.filter((h) => Math.abs(h.tier_gap) === 1)
      .sort((a, b) => Math.abs(b.difficulty_index - c.target_value) - Math.abs(a.difficulty_index - c.target_value));
    const fits = avg >= lo && avg < hi && two.length === 0 && off.length <= limit;
    const must = [...two, ...off.slice(limit)].map((h) => h.hole);
    for (let guard = 0; guard < 8; guard++) {
      const sim = holes.reduce((a, h) => a + (must.includes(h.hole) ? c.target_value : h.difficulty_index), 0) / holes.length;
      if (sim >= lo && sim < hi) break;
      const rest = holes.filter((h) => !must.includes(h.hole)).sort((a, b) => b.difficulty_index - a.difficulty_index);
      if (!rest.length) break;
      must.push((sim >= hi ? rest[0] : rest[rest.length - 1]).hole);
    }
    return { fits, changes: fits ? 0 : must.length, holes: fits ? [] : must, off: off.length };
  }

  function panelHtml(v) {
    return `<section class="section rl" id="rulePanel" aria-labelledby="rlTitle">
      <div class="section-head"><h2 id="rlTitle">Course rule · allowed off-tier holes</h2>
        <p>How many of this course's holes may play one tier away from its target. Stored in Supabase
        (<code>golf.dim_course.max_off_tier_holes</code>) and used by "Fits its level?", "Changes needed", the
        "Off-tier holes" tile and the overview totals. Holes two tiers away are never allowed.</p></div>
      <div id="rlStored"><p class="sub2">Reading the stored value…</p></div>
      <form id="rlForm" class="em-form" onsubmit="return false" hidden>
        <label for="rlNew">New value (whole number, 0–8)</label>
        <input id="rlNew" type="number" min="0" max="8" step="1" inputmode="numeric">
        <label for="rlReason">Reason (15–500 characters, saved with the change)</label>
        <textarea id="rlReason" rows="3" maxlength="500" placeholder="Why this value"></textarea>
        <label for="rlWho">Your name (2–60 characters, saved with the change as who made it)</label>
        <input id="rlWho" type="text" maxlength="60" autocomplete="name">
        <div id="rlPredict" class="rl-predict" aria-live="polite"></div>
        <div class="em-send">
          <label for="rlPhrase">Access phrase</label>
          <input id="rlPhrase" type="password" autocomplete="off" placeholder="required to save">
          <label class="em-check"><input type="checkbox" id="rlOk"> I reviewed the record, old and new value, reason and predicted effect</label>
          <button type="button" id="rlBtn" disabled>Save change</button>
        </div>
        <p class="sub2">Request marker <code id="rlReq"></code> · the database ignores a repeated marker, so a retry can't save twice.</p>
      </form>
      <div id="rlOut" class="em-out" role="status" aria-live="polite"></div>
    </section>`;
  }

  function storedHtml() {
    const ch = rule.changes || [];
    return `<dl class="em-dl">
        <dt>Record</dt><dd>${esc(rule.course_name)} (<code>${esc(rule.course_id)}</code>) · target ${esc(rule.target_tier)}</dd>
        <dt>Stored value</dt><dd><strong class="rl-val">${esc(rule.max_off_tier_holes)}</strong> off-tier holes allowed</dd>
        <dt>Revision</dt><dd>${esc(rule.rules_revision)} · last changed ${esc(when(rule.rules_updated_at))}</dd>
        <dt>Read</dt><dd>${esc(when(readAt))} from Supabase through the app's server</dd></dl>
      ${ch.length ? `<details class="tableview"><summary>Change history (${ch.length})</summary><div class="tscroll"><table>
        <thead><tr><th>When</th><th class="num">Old</th><th class="num">New</th><th class="num">Rev</th><th>Who</th><th>Reason</th></tr></thead>
        <tbody>${ch.map((c) => `<tr><td>${esc(when(c.changed_at))}</td><td class="num">${esc(c.old_value)}</td><td class="num">${esc(c.new_value)}</td>
          <td class="num">${esc(c.revision_after)}</td><td>${esc(c.changed_by || "")}</td><td>${esc(c.reason)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}
      ${cfg && !cfg.configured ? `<p class="em-warn"><strong>Saving isn't configured yet.</strong> Missing on the server: ${cfg.missing.map(esc).join(", ")}. Reading works.</p>` : ""}`;
  }

  function predictionHtml(v) {
    const raw = document.getElementById("rlNew").value;
    const nv = Number(raw);
    if (raw === "" || !Number.isInteger(nv) || nv < 0 || nv > 8) return `<p class="sub2">Enter a whole number from 0 to 8 to see the predicted effect.</p>`;
    if (nv === rule.max_off_tier_holes) return `<p class="sub2">Same as the stored value: nothing would change.</p>`;
    const now = predict(v, rule.max_off_tier_holes), next = predict(v, nv);
    const yn = (b) => (b ? "Yes" : "No");
    return `<p class="rl-h">Predicted effect (from the holes on screen, same rules as the database)</p>
      <table class="rl-tab"><thead><tr><th></th><th class="num">Now (${rule.max_off_tier_holes})</th><th class="num">After (${nv})</th></tr></thead><tbody>
        <tr><td>Fits its level?</td><td class="num">${yn(now.fits)}</td><td class="num"><strong>${yn(next.fits)}</strong></td></tr>
        <tr><td>Changes needed</td><td class="num">${now.changes}</td><td class="num"><strong>${next.changes}</strong></td></tr>
        <tr><td>Holes to change</td><td class="num">${now.holes.join(", ") || "—"}</td><td class="num"><strong>${next.holes.join(", ") || "—"}</strong></td></tr>
        <tr><td>Off-tier tile</td><td class="num">${now.off} of max ${rule.max_off_tier_holes}</td><td class="num"><strong>${next.off} of max ${nv}</strong></td></tr>
      </tbody></table>
      <p class="sub2">Unchanged: this course's Difficulty Index (${n2(v.course.course_difficulty)}), every hole's index and tier, all scores, and the other two courses.
      On the overview, "Courses that fit" and "Hole changes needed" move by the same difference.</p>`;
  }

  const fp = () => JSON.stringify([document.getElementById("rlNew").value, document.getElementById("rlReason").value.trim(), document.getElementById("rlWho").value.trim()]);
  function sync() {
    const now = fp();
    if (now !== lastFp) { requestId = uuid(); lastFp = now; }
    document.getElementById("rlReq").textContent = requestId;
    document.getElementById("rlPredict").innerHTML = predictionHtml(window.GOLF_VIEW);
    const nv = Number(document.getElementById("rlNew").value), reason = document.getElementById("rlReason").value.trim();
    const valid = document.getElementById("rlNew").value !== "" && Number.isInteger(nv) && nv >= 0 && nv <= 8 && nv !== rule.max_off_tier_holes
      && reason.length >= 15 && reason.length <= 500 && who().length >= 2;
    document.getElementById("rlBtn").disabled = !(cfg && cfg.configured && valid && document.getElementById("rlOk").checked
      && document.getElementById("rlPhrase").value.length > 0 && !document.getElementById("rlConfirm"));
  }
  const who = () => document.getElementById("rlWho").value.trim();
  const out = (h) => { document.getElementById("rlOut").innerHTML = h; };
  const errBox = (d, fallback) => `<div class="conn-result is-err"><p class="conn-title">✕ ${esc(d && d.error || fallback)}</p>` +
    (d && d.hint ? `<p class="conn-hint"><strong>How to fix:</strong> ${esc(d.hint)}</p>` : "") + `</div>`;

  function askConfirm() {
    const v = window.GOLF_VIEW, nv = Number(document.getElementById("rlNew").value), reason = document.getElementById("rlReason").value.trim();
    const p = predict(v, nv);
    out(`<div class="conn-result em-confirm" role="alertdialog" aria-labelledby="rlCfT">
      <p class="conn-title" id="rlCfT">Save this change? Nothing has been saved yet.</p>
      <dl class="em-dl"><dt>Record</dt><dd><code>golf.dim_course</code> · ${esc(rule.course_id)} ${esc(rule.course_name)}</dd>
        <dt>Field</dt><dd><code>max_off_tier_holes</code></dd>
        <dt>Change</dt><dd><strong>${esc(rule.max_off_tier_holes)} → ${nv}</strong> (only if the stored value is still ${esc(rule.max_off_tier_holes)} at revision ${esc(rule.rules_revision)})</dd>
        <dt>Reason</dt><dd>${esc(reason)}</dd>
        <dt>Changed by</dt><dd>${esc(who())}</dd>
        <dt>Predicted</dt><dd>Fits: ${p.fits ? "Yes" : "No"} · changes needed: ${p.changes}${p.holes.length ? " (" + esc(p.holes.join(", ")) + ")" : ""}</dd>
        <dt>Request marker</dt><dd><code>${esc(requestId)}</code></dd></dl>
      <button type="button" id="rlConfirm">Confirm and save</button> <button type="button" id="rlCancel" class="btn-ghost">Cancel</button></div>`);
    sync();
    document.getElementById("rlCancel").onclick = () => { out(`<div class="conn-result"><p class="conn-title">Cancelled. Nothing was saved.</p></div>`); sync(); };
    document.getElementById("rlConfirm").onclick = () => save(nv, reason, p);
    document.getElementById("rlConfirm").focus();
  }

  async function save(nv, reason, predicted) {
    const v = window.GOLF_VIEW;
    document.getElementById("rlConfirm").disabled = true;
    out(`<p class="ai-wait">Saving through the app's server…</p>`);
    const before = { fits: v.course.fits, changes: v.course.changes_needed, holes: v.course.holes_to_change || [], difficulty: v.course.course_difficulty };
    try {
      const res = await fetch("/api/course-rule", { method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Action-Phrase": document.getElementById("rlPhrase").value },
        body: JSON.stringify({ course: rule.course_id, new_value: nv, expected_value: rule.max_off_tier_holes, expected_revision: rule.rules_revision,
          reason, changed_by: who(), request_id: requestId, source_context: `Level 2 course page ${rule.course_id}, period ${v.period.from}..${v.period.to}` }) });
      let d = null; try { d = await res.json(); } catch { /* not JSON */ }
      if (res.ok && d && d.ok) {
        // The page keeps earlier database answers in memory, so reload it: every figure is then read fresh from Supabase,
        // which also shows that the saved value persists. The saved response survives the reload in sessionStorage.
        try { sessionStorage.setItem(KEY, JSON.stringify({ result: d, predicted, before, requestId, course: rule.course_id })); } catch { /* private mode */ }
        out(`<p class="ai-wait">Saved. Reloading to read every figure fresh from the database…</p>`);
        location.reload();
      } else if (res.status === 409) {
        out(errBox(d, "Conflict.") + `<p class="sub2">Stored now: ${esc(d.current_value)} at revision ${esc(d.current_revision)}. <button type="button" id="rlReread">Read the stored value again</button></p>`);
        document.getElementById("rlReread").onclick = () => load(true);
      } else out(errBox(d, `The app's server answered with HTTP ${res.status}. Nothing is known to be saved.`));
    } catch {
      out(errBox({ error: "No answer from the app's server, so it's unknown whether the change was saved.",
        hint: "Read the stored value again first. The same request marker can't save twice." }));
    }
  }

  function afterSaveHtml(v) {
    const { result: r, predicted: p, before: b } = afterSave;
    const c = v.course, actualHoles = c.holes_to_change || [], marker = afterSave.requestId;
    const same = c.fits === p.fits && c.changes_needed === p.changes && actualHoles.join(",") === p.holes.join(",");
    return `<div class="conn-result is-ok"><p class="conn-title">✓ Saved in Supabase (change ${esc(r.change_id)}, revision ${esc(r.revision)}) · ${esc(r.status)}</p>
      <dl class="em-dl"><dt>Value</dt><dd>${esc(r.old_value)} → <strong>${esc(r.new_value)}</strong></dd><dt>Saved at</dt><dd>${esc(when(r.changed_at))}</dd>
        <dt>Request marker</dt><dd><code>${esc(marker)}</code></dd>
        <dt>Read back</dt><dd>Stored value ${esc(rule.max_off_tier_holes)} at revision ${esc(rule.rules_revision)}, read fresh after a page reload</dd></dl>
      <table class="rl-tab"><thead><tr><th></th><th class="num">Before</th><th class="num">Predicted</th><th class="num">Now (fresh read)</th></tr></thead><tbody>
        <tr><td>Fits its level?</td><td class="num">${b.fits ? "Yes" : "No"}</td><td class="num">${p.fits ? "Yes" : "No"}</td><td class="num"><strong>${c.fits ? "Yes" : "No"}</strong></td></tr>
        <tr><td>Changes needed</td><td class="num">${b.changes}</td><td class="num">${p.changes}</td><td class="num"><strong>${c.changes_needed}</strong></td></tr>
        <tr><td>Holes to change</td><td class="num">${b.holes.join(", ") || "—"}</td><td class="num">${p.holes.join(", ") || "—"}</td><td class="num"><strong>${actualHoles.join(", ") || "—"}</strong></td></tr>
        <tr><td>Difficulty Index</td><td class="num">${n2(b.difficulty)}</td><td class="num">unchanged</td><td class="num"><strong>${n2(c.course_difficulty)}</strong></td></tr>
      </tbody></table>
      <p class="conn-hint">${same ? "✓ The recalculated figures match the prediction." : "✕ The recalculated figures differ from the prediction. Check before relying on them."}
      Check the overview totals too.</p></div>`;
  }

  async function load(keepForm) {
    const id = courseId();
    if (!afterSave) {
      try { const saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); sessionStorage.removeItem(KEY);
        if (saved && saved.course === id) afterSave = saved; } catch { /* nothing stored */ }
    }
    try {
      const res = await fetch("/api/course-rule?course=" + encodeURIComponent(id), { headers: { Accept: "application/json" } });
      const d = await res.json();
      if (!res.ok || !d.ok) throw d;
      rule = d.rule; cfg = { configured: d.configured, missing: d.missing }; readAt = new Date().toISOString();
      document.getElementById("rlStored").innerHTML = storedHtml();
      const form = document.getElementById("rlForm");
      form.hidden = false;
      if (!keepForm) { document.getElementById("rlNew").value = ""; document.getElementById("rlOk").checked = false; }
      if (afterSave) { out(afterSaveHtml(window.GOLF_VIEW)); afterSave = null; } else if (keepForm) out(`<p class="sub2">Read again: stored value ${esc(rule.max_off_tier_holes)} at revision ${esc(rule.rules_revision)}. Reconsider the change before saving.</p>`);
      lastFp = null; sync();
    } catch (e) {
      document.getElementById("rlStored").innerHTML = errBox(e && e.error ? e : null, "Couldn't read the stored value.");
    }
  }

  function mount() {
    const v = window.GOLF_VIEW, anchor = main.querySelector(".tiles");
    if (!v || v.view !== "Level 2 course diagnostics" || !anchor || document.getElementById("rulePanel")) return;
    const emailPanel = document.getElementById("emailPanel");
    (emailPanel || main.querySelector(".ai-row") || anchor).insertAdjacentHTML("afterend", panelHtml(v));
    ["rlNew", "rlReason", "rlWho", "rlPhrase"].forEach((id) => document.getElementById(id).addEventListener("input", () => {
      if (document.getElementById("rlConfirm")) out(`<p class="sub2">Changed, so the confirmation was closed. Review and press Save change again.</p>`);
      sync(); }));
    document.getElementById("rlOk").addEventListener("change", sync);
    document.getElementById("rlBtn").addEventListener("click", askConfirm);
    load(false);
  }
  new MutationObserver(mount).observe(main, { childList: true });
})();
