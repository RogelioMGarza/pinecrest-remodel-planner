/* "Create a follow-up task" (Trello) on the course page (Level 2).
   Pre-fills an editable card title and description from this course's result in window.GOLF_VIEW (same period and
   values as the screen). The server route /api/trello-card holds the Trello key and token, the one permitted list and
   the access-phrase check; the page only sees the board and list names. Nothing is created until "Confirm and create". */
(() => {
  "use strict";
  const main = document.getElementById("main");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n2 = (v) => (v === null || v === undefined ? "n/a" : Number(v).toFixed(2));
  const fmtDay = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const when = (t) => (t ? new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "never");
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  const UNITS = { "Green slope": "%", "Sand area": " m²", "Lake on route": "%", "River in hole": " m", "Elevation (uphill +)": " ft", "Dogleg": "°", "Length vs par norm": " yd" };

  let status = null, requestId = null, lastFp = null, created = null, approved = null;

  function draft(v) {
    const c = v.course, p = v.period, holes = v.holes || [];
    const link = `${location.origin}/${location.hash.split("?")[0]}?from=${p.from}&to=${p.to}`;
    const [lo, hi] = c.target_band || [];
    const band = hi > 50 ? `${lo} and above` : lo > 0 ? `${lo}–${hi}` : `below ${hi}`;
    const must = holes.filter((h) => (c.holes_to_change || []).includes(h.hole));
    const scope = `${fmtDay(p.from)} – ${fmtDay(p.to)}, all skill levels`;
    let title, finding = [], explain = [], next, reply;
    if (c.course_difficulty === null) {
      title = `${c.name}: confirm rating with more rounds before any remodel decision`;
      finding.push(`${c.name} can't be rated for ${scope}: fewer than 30 scores from some skill level on some holes.`);
      next = "Re-check with the full season, or collect more rounds from the missing skill level, before deciding anything.";
      reply = "Comment with the period you used and whether the course fits once it is rated.";
    } else if (c.fits) {
      title = `${c.name}: confirm no remodel is needed (plays at its ${c.target_tier} target)`;
      finding.push(`${c.name} (target ${c.target_tier}, band ${band}) has a Difficulty Index of ${n2(c.course_difficulty)} and fits its level. No hole changes are needed.`);
      next = "Confirm with the course manager that no remodel work is planned for this course this season.";
      reply = "Comment with the decision (keep as is / other reason) and who made it, then move the card to Done.";
    } else {
      title = `${c.name}: investigate remodel of ${must.map((h) => h.hole).join(", ")} (off its ${c.target_tier} target)`;
      finding.push(`${c.name} (target ${c.target_tier}, band ${band}) has a Difficulty Index of ${n2(c.course_difficulty)} and does not fit its level. ` +
        `${c.changes_needed} hole change${c.changes_needed === 1 ? " is" : "s are"} needed (course rule: at most ${c.max_off_tier_holes} off-tier hole${c.max_off_tier_holes === 1 ? "" : "s"}, none two tiers away).`);
      must.forEach((h) => finding.push(`- ${h.hole} (par ${h.par}, ${h.length_yd} yd): Difficulty Index ${n2(h.difficulty_index)}, plays ${h.tier} on a ${c.target_tier} course` +
        `${Math.abs(h.tier_gap) >= 2 ? " (two tiers away, never allowed)" : ""}. Beginners ${h.over_par_by_level.beginner > 0 ? "+" : ""}${n2(h.over_par_by_level.beginner)} over par, advanced ${h.over_par_by_level.advanced > 0 ? "+" : ""}${n2(h.over_par_by_level.advanced)}.`));
      must.filter((h) => h.main_driver).forEach((h) => { const d = h.main_driver;
        explain.push(`- ${h.hole}: most unusual feature is ${d.feature.toLowerCase()} ${d.value}${UNITS[d.feature] || ""} (${d.sd_vs_park_avg > 0 ? "+" : ""}${d.sd_vs_park_avg} SD vs the park average).`); });
      next = `Walk ${must.map((h) => h.hole).join(", ")} and check the feature named for each hole. For each, propose one remodel option that would bring it to ${c.target_tier} ` +
        `(target value ${c.target_value}), or explain why it should stay as it is.`;
      reply = "Comment per hole with: what you measured on site, the proposed change, a rough cost/effort (S/M/L) and any risk. " +
        "Move the card to Done only after a decision is recorded; creating this card does not assign or resolve it.";
    }
    const desc = [
      "**Finding (observed)**", ...finding, "",
      ...(explain.length ? ["**Possible explanation (not proven)**", ...explain,
        "These are associations in the data, not measured causes; a before/after comparison is needed once a hole is changed.", ""] : []),
      "**Requested next step**", next, "",
      "**Useful response**", reply, "",
      "**Source**", `Pinecrest Remodel Planner · ${c.name} course diagnostics · ${scope}`, link,
      "Difficulty Index = average strokes over par, weighted equally across Beginner, Intermediate and Advanced (needs ≥ 30 scores per level). Tiers: Easy < 1.2, Medium 1.2–1.9, Hard ≥ 1.9.",
      "SYNTHETIC DATA: players, scores and courses are generated to demonstrate the method.",
    ].join("\n");
    return { title, desc };
  }

  function destHtml() {
    if (!status) return `<p class="sub2">Checking the Trello connection…</p>`;
    if (!status.ok) return `<p class="em-warn">Trello route not available on this copy of the app.</p>`;
    const d = status.destination;
    const parts = [];
    if (d) parts.push(`<div class="em-row"><span class="em-k">To</span><span>Board <strong>${esc(d.board)}</strong> › list <strong>${esc(d.list)}</strong> <span class="sub2">(list id …${esc(d.list_id_tail)}, fixed on the server)</span></span></div>`);
    if (status.token) parts.push(`<div class="em-row"><span class="em-k">Access</span><span>Token scope ${esc(status.token.scopes.join(", ") || "unknown")} · expires ${status.token.expires ? esc(when(status.token.expires)) : "<strong>never</strong> (consider an expiring token)"}</span></div>`);
    if (status.problem) parts.push(`<p class="em-warn">${esc(status.problem)}</p>`);
    if (!status.configured && status.missing.length) parts.push(`<p class="em-warn"><strong>Not configured yet, so no card can be created.</strong> Missing on the server: ${status.missing.map(esc).join(", ")}.</p>`);
    if (status.choose_list) parts.push(`<details class="tableview" open><summary>Lists this token can see (pick one for TRELLO_LIST_ID)</summary><div class="tscroll"><table>
      <thead><tr><th>Board</th><th>List</th><th>List id</th></tr></thead><tbody>${status.choose_list.flatMap((b) => b.lists.map((l) =>
        `<tr><td>${esc(b.board)}</td><td>${esc(l.name)}</td><td><code>${esc(l.id)}</code></td></tr>`)).join("")}</tbody></table></div></details>`);
    return parts.join("");
  }

  function panelHtml(v) {
    const d = draft(v);
    return `<section class="section em" id="taskPanel" aria-labelledby="tkTitle">
      <div class="section-head"><h2 id="tkTitle">Create a follow-up task (Trello)</h2>
        <p>Pre-filled from this course and period. Edit it, review the destination, then create one card. The board and list are fixed on the server.</p></div>
      <div id="tkDest">${destHtml()}</div>
      <form class="em-form" onsubmit="return false">
        <div class="em-row"><span class="em-k">Source</span><span>${esc(v.course.name)} · ${esc(fmtDay(v.period.from))} – ${esc(fmtDay(v.period.to))} · Level 2 course diagnostics</span></div>
        <label for="tkName">Card title</label>
        <input id="tkName" maxlength="200" value="${esc(d.title)}">
        <label for="tkDesc">Description (Markdown)</label>
        <textarea id="tkDesc" rows="16" maxlength="5800">${esc(d.desc)}</textarea>
        <div class="em-send">
          <label for="tkPhrase">Access phrase</label>
          <input id="tkPhrase" type="password" autocomplete="off" placeholder="required to create">
          <label class="em-check"><input type="checkbox" id="tkOk"> I reviewed the destination, title and description</label>
          <button type="button" id="tkBtn" disabled>Create card</button>
          <button type="button" id="tkReset" class="btn-ghost">Restore pre-filled text</button>
        </div>
        <p class="sub2">Request marker <code id="tkReq"></code> · saved at the end of the card; a retry with the same text finds it instead of creating a duplicate.</p>
      </form>
      <div id="tkOut" class="em-out" role="status" aria-live="polite"></div>
    </section>`;
  }

  const val = (id) => document.getElementById(id).value.trim();
  const fp = () => JSON.stringify([val("tkName"), val("tkDesc")]);
  function sync() {
    const now = fp();
    if (now !== lastFp) { requestId = uuid(); lastFp = now; }
    document.getElementById("tkReq").textContent = requestId;
    const ok = status && status.configured && document.getElementById("tkOk").checked && document.getElementById("tkPhrase").value.length > 0 &&
      val("tkName") && val("tkDesc") && !(created && created.fp === now) && !document.getElementById("tkConfirm");
    document.getElementById("tkBtn").disabled = !ok;
  }
  const out = (h) => { document.getElementById("tkOut").innerHTML = h; };
  const errBox = (d, fallback) => `<div class="conn-result is-err"><p class="conn-title">✕ ${esc(d && d.error || fallback)}</p>` +
    (d && d.hint ? `<p class="conn-hint"><strong>How to fix:</strong> ${esc(d.hint)}</p>` : "") + `</div>`;

  function askConfirm() {
    const d = status.destination;
    out(`<div class="conn-result em-confirm" role="alertdialog" aria-labelledby="tkCfT">
      <p class="conn-title" id="tkCfT">Create this card? Nothing has been created yet.</p>
      <dl class="em-dl"><dt>Board</dt><dd>${esc(d.board)}</dd><dt>List</dt><dd>${esc(d.list)} (…${esc(d.list_id_tail)})</dd>
        <dt>Title</dt><dd>${esc(val("tkName"))}</dd><dt>Description</dt><dd>${val("tkDesc").split("\n").length} lines, ${val("tkDesc").length} characters (shown in full above)</dd>
        <dt>Request marker</dt><dd><code>${esc(requestId)}</code></dd></dl>
      <button type="button" id="tkConfirm">Confirm and create</button> <button type="button" id="tkCancel" class="btn-ghost">Cancel</button></div>`);
    sync();
    document.getElementById("tkCancel").onclick = () => { out(`<div class="conn-result"><p class="conn-title">Cancelled. No card was created.</p></div>`); sync(); };
    document.getElementById("tkConfirm").onclick = createNow;
    document.getElementById("tkConfirm").focus();
  }

  async function createNow() {
    document.getElementById("tkConfirm").disabled = true;
    approved = { title: val("tkName"), desc: val("tkDesc"), fp: fp() };
    out(`<p class="ai-wait">Creating the card through the app's server…</p>`);
    try {
      const res = await fetch("/api/trello-card", { method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Action-Phrase": document.getElementById("tkPhrase").value },
        body: JSON.stringify({ title: approved.title, description: approved.desc, request_id: requestId }) });
      let d = null; try { d = await res.json(); } catch { /* not JSON */ }
      if (res.ok && d && d.ok) {
        created = { ...d, fp: approved.fp };
        out(`<div class="conn-result is-ok"><p class="conn-title">✓ ${d.status === "already_created" ? "Already created earlier with this request marker (no duplicate made)" : "Created in Trello"}</p>
          <dl class="em-dl"><dt>Card</dt><dd><a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url)}</a></dd><dt>Card id</dt><dd><code>${esc(d.id)}</code></dd>
          <dt>Request marker</dt><dd><code>${esc(d.request_id)}</code></dd></dl>
          <p class="conn-hint">Created is not assigned or resolved. Read the card back to compare it with what you approved.</p>
          <button type="button" id="tkCheck">Read the card back from Trello</button><div id="tkCheckOut"></div></div>`);
        document.getElementById("tkCheck").onclick = () => checkCard(d.id);
      } else out(errBox(d, `The app's server answered with HTTP ${res.status}. No card is known to be created.`));
    } catch {
      out(errBox({ error: "No answer from the app's server, so it's unknown whether the card was created.",
        hint: "Open the list in Trello first. Creating again with the same text is safe: the server finds the request marker instead of duplicating." }));
    }
    sync();
  }

  async function checkCard(id) {
    const box = document.getElementById("tkCheckOut");
    box.innerHTML = `<p class="ai-wait">Reading the card from Trello…</p>`;
    try {
      const res = await fetch("/api/trello-card?id=" + encodeURIComponent(id), { headers: { Accept: "application/json" } });
      const d = await res.json();
      if (!res.ok || !d.ok) { box.innerHTML = errBox(d, "Couldn't read the card."); return; }
      const body = (d.desc || "").split("\n\n---\nRequest marker: ")[0].trim();
      const same = (a, b) => (a ? "✓ matches what you approved" : "✕ " + b);
      box.innerHTML = `<dl class="em-dl"><dt>Where</dt><dd>${esc(d.board)} › ${esc(d.list)} ${d.in_permitted_list ? "✓ permitted list" : "✕ not the permitted list"}${d.archived ? " · archived" : ""}</dd>
        <dt>Title</dt><dd>${same(d.name === approved.title, "differs: " + esc(d.name))}</dd>
        <dt>Description</dt><dd>${same(body === approved.desc, "differs from the approved text")}</dd>
        <dt>Assigned</dt><dd>${d.members ? d.members + " member(s)" : "nobody yet"}</dd>
        <dt>Due</dt><dd>${d.due ? esc(when(d.due)) + (d.due_complete ? " · complete" : "") : "none"}</dd>
        <dt>Last activity</dt><dd>${esc(when(d.last_activity))}</dd></dl>`;
    } catch { box.innerHTML = errBox(null, "Couldn't reach the app's server."); }
  }

  async function loadStatus() {
    try { const r = await fetch("/api/trello-card", { headers: { Accept: "application/json" } }); status = r.ok ? await r.json() : { ok: false }; }
    catch { status = { ok: false }; }
  }

  function mount() {
    const v = window.GOLF_VIEW;
    const anchor = document.getElementById("rulePanel") || document.getElementById("emailPanel") || main.querySelector(".ai-row");
    if (!v || v.view !== "Level 2 course diagnostics" || !anchor || document.getElementById("taskPanel")) return;
    anchor.insertAdjacentHTML("afterend", panelHtml(v));
    lastFp = null; created = null; sync();
    ["tkName", "tkDesc", "tkPhrase"].forEach((id) => document.getElementById(id).addEventListener("input", () => {
      if (document.getElementById("tkConfirm")) out(`<p class="sub2">Changed, so the confirmation was closed. Review and press Create card again.</p>`);
      sync(); }));
    document.getElementById("tkOk").addEventListener("change", sync);
    document.getElementById("tkBtn").addEventListener("click", askConfirm);
    document.getElementById("tkReset").addEventListener("click", () => {
      const d = draft(window.GOLF_VIEW);
      document.getElementById("tkName").value = d.title; document.getElementById("tkDesc").value = d.desc;
      document.getElementById("tkOk").checked = false; sync();
    });
  }
  function refresh() { const el = document.getElementById("tkDest"); if (el) { el.innerHTML = destHtml(); sync(); } }

  loadStatus().then(refresh);
  // The rule panel mounts after an async read, so watch the whole main area, not only its direct children.
  new MutationObserver(mount).observe(main, { childList: true, subtree: true });
})();
