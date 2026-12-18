/* "Open a technical investigation" (GitHub issue) on the course page (Level 2).
   Pre-fills an editable issue from this course's result in window.GOLF_VIEW (same period and values as the screen) and the
   course's rule history. Separates observed behavior, expected behavior, evidence and the requested investigation.
   The server route /api/github-issue holds the token, the one permitted repository and the access-phrase check; the page
   only sees the repository name. Nothing is opened until "Confirm and open". */
(() => {
  "use strict";
  const main = document.getElementById("main");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n2 = (v) => (v === null || v === undefined ? "n/a" : Number(v).toFixed(2));
  const n3 = (v) => (v === null || v === undefined ? "n/a" : Number(v).toFixed(3));
  const fmtDay = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const when = (t) => (t ? new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "never");
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

  let status = null, rules = null, rulesFor = null, requestId = null, lastFp = null, created = null, approved = null;

  function analyse(v) {
    const c = v.course, holes = (v.holes || []).filter((h) => h.difficulty_index !== null && h.difficulty_index !== undefined);
    const tv = Number(c.target_value), [lo, hi] = c.target_band || [];
    const htc = c.holes_to_change || [];
    const outside = (di) => (di < lo ? lo - di : di >= hi ? di - hi : 0);
    const one = holes.filter((h) => Math.abs(h.tier_gap) === 1)
      .map((h) => ({ ...h, dist: Math.abs(h.difficulty_index - tv), out: outside(h.difficulty_index), marked: htc.includes(h.hole) }))
      .sort((a, b) => b.dist - a.dist);
    const two = holes.filter((h) => Math.abs(h.tier_gap) >= 2);
    const sim = (ids) => holes.reduce((s, h) => s + (ids.includes(h.hole) ? tv : h.difficulty_index), 0) / holes.length;
    const inBand = (a) => a >= lo && a < hi;
    const changed = one.filter((h) => h.marked), kept = one.filter((h) => !h.marked);
    const inverted = changed.filter((ch) => kept.some((k) => k.dist > ch.dist));
    return { c, holes, tv, lo, hi, htc, one, two, changed, kept, inverted, sim, inBand };
  }

  function draft(v) {
    const a = analyse(v), c = a.c, p = v.period;
    const link = `${location.origin}/${location.hash.split("?")[0]}?from=${p.from}&to=${p.to}`;
    const scope = `${fmtDay(p.from)} – ${fmtDay(p.to)}, all skill levels, minimum 30 scores per skill level`;
    const band = a.hi > 50 ? `${a.lo} and above` : `${a.lo}–${a.hi}`;
    const last = rules && rules.rule && (rules.rule.changes || [])[0];
    const status = (h) => (h.marked ? "marked for remodel" : "kept (allowed)");
    const table = ["| Hole | Plays | Difficulty Index | Distance from target value " + a.tv + " | Distance outside band " + band + " | Status in app |",
      "|---|---|---|---|---|---|",
      ...a.one.map((h) => `| ${h.hole} | ${h.tier} (one tier off) | ${n3(h.difficulty_index)} | ${n3(h.dist)} | ${n3(h.out)} | ${status(h)} |`),
      ...a.two.map((h) => `| ${h.hole} | ${h.tier} (two tiers off) | ${n3(h.difficulty_index)} | ${n3(Math.abs(h.difficulty_index - a.tv))} | — | always marked |`)];
    const history = last ? [`- Rule history: change #${last.change_id} on ${when(last.changed_at)} set ${last.field} from ${last.old_value} to ${last.new_value} (revision ${last.revision_after}). ` +
      "That write was verified (stored value, revision, single log row). This issue is not about that change; it is about which hole the calculation picks after it."] : [];
    let title, observed, expected, evidence, notKnown, ask;
    if (a.inverted.length) {
      const ch = a.inverted.map((h) => h.hole).join(", "), kp = a.kept.filter((k) => a.inverted.some((x) => k.dist > x.dist)).map((h) => h.hole).join(", ");
      const simA = a.sim(a.htc), simB = a.sim(a.htc.filter((h) => !a.inverted.some((x) => x.hole === h)).concat(a.kept.slice(0, a.inverted.length).map((h) => h.hole)));
      title = `Changes needed: ${c.name} marks ${ch} for remodel but keeps ${kp}, which is farther from target. Confirm the selection order`;
      observed = [`For ${scope}, the app (function \`golf.course_changes_needed\`) returns changes_needed = ${c.changes_needed} and holes_to_change = [${a.htc.join(", ")}] for ${c.name} (target ${c.target_tier}, band ${band}, target value ${a.tv}).`,
        `${c.name} has ${a.one.length} one-tier-off holes and its rule allows ${c.max_off_tier_holes}. The calculation keeps ${kp} as allowed and marks ${ch} for remodel, although ${kp} is farther from the target, both from the target value and from the band edge (table below).`];
      expected = ["The KPI definition (SEMANTIC_MODEL.md, KPI 5, and DATA_DICTIONARY.md) says: off-tier holes beyond the limit, **furthest from target first**. Read literally, the hole farthest from target would be the first one marked for remodel, i.e. " + kp + ", not " + ch + ".",
        "The sentence can also be read as \"rank furthest first and keep those\", so the intended rule needs to be confirmed before deciding which side (code or documentation) is wrong."];
      evidence = [...table, "",
        `- Simulated course average with the app's choice (${a.htc.join(", ")} at ${a.tv}): ${n3(simA)} (${a.inBand(simA) ? "inside" : "outside"} the band).`,
        `- Simulated average if ${kp} were marked instead of ${ch}: ${n3(simB)} (${a.inBand(simB) ? "inside" : "outside"} the band).`,
        `- So the **count** of changes is the same either way (${c.changes_needed}); what differs is **which hole** the plan sends to remodel, the hole page's "must change" label and any follow-up based on it.`,
        `- Current course average: ${n3(c.course_difficulty)}. Course fits now: ${c.fits ? "yes" : "no"}.`, ...history];
      notKnown = ["- Whether the current order is a bug or a deliberate choice (for example, keeping the most distinctive hole for variety).",
        "- Where to look first: the selection happens in the `order by abs(difficulty_index - target_value) desc offset max_off_tier_holes` step of `golf.course_changes_needed` (supabase/05_kpi_functions.sql). That is a lead for the reviewer, not a confirmed cause.",
        "- Whether other periods or courses hit the same case. With the default limit of 2 no course did in the full season, so the validation checks never covered it."];
      ask = ["1. Confirm the intended rule: when a course has more one-tier-off holes than allowed, which ones stay?",
        `2. Check \`golf.course_changes_needed\` against that rule using this case (${c.name}, limit ${c.max_off_tier_holes}, full season).`,
        "3. Add a regression check for this case to supabase/06_validation.sql, whichever way it is decided.",
        "4. If the code or the documentation changes, list what else is affected: the app's \"must change\" labels and earlier outputs (email, Trello card), which are snapshots and won't update themselves.",
        "", "Please don't change data or the course rule as part of this investigation."];
    } else {
      title = `Changes needed: verify ${c.name}'s hole selection for ${fmtDay(p.from)} – ${fmtDay(p.to)}`;
      observed = [`For ${scope}, \`golf.course_changes_needed\` returns changes_needed = ${c.changes_needed ?? "n/a"} and holes_to_change = [${a.htc.join(", ")}] for ${c.name} (target ${c.target_tier}, band ${band}, rule limit ${c.max_off_tier_holes} off-tier holes).`,
        "No inconsistency is visible in this view; describe here what you observed that needs checking."];
      expected = ["Per SEMANTIC_MODEL.md KPI 5: (a) holes two tiers away, (b) off-tier holes beyond the limit, furthest from target first, (c) more holes until the average is in band."];
      evidence = [...table, "", `- Current course average: ${n3(c.course_difficulty)}. Simulated average with the app's choice: ${n3(a.sim(a.htc))}.`, ...history];
      notKnown = ["- Cause not investigated."];
      ask = ["1. Re-run the calculation for this course and period and confirm the selection matches the KPI definition."];
    }
    const body = [
      "## Observed behavior", ...observed, "",
      "## Expected behavior", ...expected, "",
      "## Evidence", ...evidence, "",
      "## Not established yet", ...notKnown, "",
      "## Requested investigation", ...ask, "",
      "## Useful response",
      "A comment with: the intended rule, whether the function matches it, and the proposed fix (code, documentation or both) with its impact, **before** any change is merged. Close the issue only after that decision is recorded.", "",
      "## Source",
      `Pinecrest Remodel Planner · ${c.name} course diagnostics (Level 2) · ${scope}`, link,
      "Data: Supabase schema `golf`, read through the app's RPC `golf_course`. Difficulty Index = average strokes over par, weighted equally across Beginner, Intermediate and Advanced. Tiers: Easy < 1.2, Medium 1.2–1.9, Hard ≥ 1.9.",
      "SYNTHETIC DATA: players, scores and courses are generated to demonstrate the method.",
    ].join("\n");
    return { title: title.slice(0, 200), body, anomaly: a.inverted.length > 0 };
  }

  function destHtml() {
    if (!status) return `<p class="sub2">Checking the GitHub connection…</p>`;
    if (!status.ok) return `<p class="em-warn">GitHub route not available on this copy of the app.</p>`;
    const r = status.repository, t = status.token, parts = [];
    if (r) parts.push(`<div class="em-row"><span class="em-k">To</span><span>Repository <strong>${esc(r.full_name)}</strong> (${r.private ? "private" : "public"}) · Issues ${r.has_issues ? "on" : "<strong>off</strong>"} <span class="sub2">(fixed on the server)</span></span></div>`);
    if (t) parts.push(`<div class="em-row"><span class="em-k">Access</span><span>${esc(t.type)} token · Issues read ${t.issues_read ? "✓" : "✕"} · expires ${t.expires ? esc(t.expires) : "<strong>never</strong> (consider an expiring token)"}</span></div>`);
    if (status.problem) parts.push(`<p class="em-warn">${esc(status.problem)}</p>`);
    if (!status.configured && status.missing.length) parts.push(`<p class="em-warn"><strong>Not configured yet, so no issue can be opened.</strong> Missing on the server: ${status.missing.map(esc).join(", ")}.</p>`);
    return parts.join("");
  }

  function panelHtml(v) {
    const d = draft(v);
    return `<section class="section em" id="issuePanel" aria-labelledby="isTitle">
      <div class="section-head"><h2 id="isTitle">Open a technical investigation (GitHub issue)</h2>
        <p>Pre-filled from this course's changes-needed calculation. It requests an investigation and changes no code or data. Edit it, review the repository, then open one issue.</p></div>
      <div id="isDest">${destHtml()}</div>
      ${d.anomaly ? `<p class="sub2">This view shows a selection question: a hole farther from target is kept while a nearer one is marked for remodel.</p>` : ""}
      <form class="em-form" onsubmit="return false">
        <div class="em-row"><span class="em-k">Source</span><span>${esc(v.course.name)} · ${esc(fmtDay(v.period.from))} – ${esc(fmtDay(v.period.to))} · Level 2 course diagnostics</span></div>
        <label for="isName">Issue title</label>
        <input id="isName" maxlength="200" value="${esc(d.title)}">
        <label for="isBody">Description (Markdown)</label>
        <textarea id="isBody" rows="18" maxlength="19000">${esc(d.body)}</textarea>
        <div class="em-send">
          <label for="isPhrase">Access phrase</label>
          <input id="isPhrase" type="password" autocomplete="off" placeholder="required to open">
          <label class="em-check"><input type="checkbox" id="isOk"> I reviewed the repository, title and description</label>
          <button type="button" id="isBtn" disabled>Open issue</button>
          <button type="button" id="isReset" class="btn-ghost">Restore pre-filled text</button>
        </div>
        <p class="sub2">Request marker <code id="isReq"></code> · saved at the end of the issue; a retry with the same text finds it instead of opening a duplicate.</p>
      </form>
      <div id="isOut" class="em-out" role="status" aria-live="polite"></div>
    </section>`;
  }

  const val = (id) => document.getElementById(id).value.trim();
  const fp = () => JSON.stringify([val("isName"), val("isBody")]);
  function sync() {
    const now = fp();
    if (now !== lastFp) { requestId = uuid(); lastFp = now; }
    document.getElementById("isReq").textContent = requestId;
    const ok = status && status.configured && document.getElementById("isOk").checked && document.getElementById("isPhrase").value.length > 0 &&
      val("isName") && val("isBody") && !(created && created.fp === now) && !document.getElementById("isConfirm");
    document.getElementById("isBtn").disabled = !ok;
  }
  const out = (h) => { document.getElementById("isOut").innerHTML = h; };
  const errBox = (d, fallback) => `<div class="conn-result is-err"><p class="conn-title">✕ ${esc(d && d.error || fallback)}</p>` +
    (d && d.hint ? `<p class="conn-hint"><strong>How to fix:</strong> ${esc(d.hint)}</p>` : "") + `</div>`;

  function askConfirm() {
    const r = status.repository;
    out(`<div class="conn-result em-confirm" role="alertdialog" aria-labelledby="isCfT">
      <p class="conn-title" id="isCfT">Open this issue? Nothing has been opened yet.</p>
      <dl class="em-dl"><dt>Repository</dt><dd>${esc(r.full_name)} (${r.private ? "private" : "public"})</dd>
        <dt>Title</dt><dd>${esc(val("isName"))}</dd><dt>Description</dt><dd>${val("isBody").split("\n").length} lines, ${val("isBody").length} characters (shown in full above)</dd>
        <dt>Request marker</dt><dd><code>${esc(requestId)}</code></dd></dl>
      <button type="button" id="isConfirm">Confirm and open</button> <button type="button" id="isCancel" class="btn-ghost">Cancel</button></div>`);
    sync();
    document.getElementById("isCancel").onclick = () => { out(`<div class="conn-result"><p class="conn-title">Cancelled. No issue was opened.</p></div>`); sync(); };
    document.getElementById("isConfirm").onclick = openNow;
    document.getElementById("isConfirm").focus();
  }

  async function openNow() {
    document.getElementById("isConfirm").disabled = true;
    approved = { title: val("isName"), body: val("isBody"), fp: fp() };
    out(`<p class="ai-wait">Opening the issue through the app's server…</p>`);
    try {
      const res = await fetch("/api/github-issue", { method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Action-Phrase": document.getElementById("isPhrase").value },
        body: JSON.stringify({ title: approved.title, body: approved.body, request_id: requestId }) });
      let d = null; try { d = await res.json(); } catch { /* not JSON */ }
      if (res.ok && d && d.ok) {
        created = { ...d, fp: approved.fp };
        out(`<div class="conn-result is-ok"><p class="conn-title">✓ ${d.status === "already_created" ? "Already opened earlier with this request marker (no duplicate made)" : "Issue opened on GitHub"}</p>
          <dl class="em-dl"><dt>Issue</dt><dd><a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.repo)}#${esc(d.number)}</a></dd><dt>URL</dt><dd>${esc(d.url)}</dd>
          <dt>Request marker</dt><dd><code>${esc(d.request_id)}</code></dd></dl>
          <p class="conn-hint">Opened is not assigned, investigated or fixed. Read the issue back to compare it with what you approved.</p>
          <button type="button" id="isCheck">Read the issue back from GitHub</button><div id="isCheckOut"></div></div>`);
        document.getElementById("isCheck").onclick = () => checkIssue(d.number);
      } else out(errBox(d, `The app's server answered with HTTP ${res.status}. No issue is known to be opened.`));
    } catch {
      out(errBox({ error: "No answer from the app's server, so it's unknown whether the issue was opened.",
        hint: "Open the repository's Issues tab first. Opening again with the same text is safe: the server finds the request marker instead of duplicating." }));
    }
    sync();
  }

  async function checkIssue(n) {
    const box = document.getElementById("isCheckOut");
    box.innerHTML = `<p class="ai-wait">Reading the issue from GitHub…</p>`;
    try {
      const res = await fetch("/api/github-issue?number=" + encodeURIComponent(n), { headers: { Accept: "application/json" } });
      const d = await res.json();
      if (!res.ok || !d.ok) { box.innerHTML = errBox(d, "Couldn't read the issue."); return; }
      const body = (d.body || "").replace(/\r\n/g, "\n").split("\n\n---\nRequest marker: ")[0].trim();
      const same = (ok, b) => (ok ? "✓ matches what you approved" : "✕ " + b);
      box.innerHTML = `<dl class="em-dl"><dt>Where</dt><dd>${esc(d.repo)}#${esc(d.number)} ${d.is_pull_request ? "· ✕ this is a pull request" : "· issue (not a pull request)"}</dd>
        <dt>Title</dt><dd>${same(d.title === approved.title, "differs: " + esc(d.title))}</dd>
        <dt>Description</dt><dd>${same(body === approved.body, "differs from the approved text")}</dd>
        <dt>State</dt><dd>${esc(d.state)}${d.state_reason ? " (" + esc(d.state_reason) + ")" : ""}</dd>
        <dt>Assigned</dt><dd>${d.assignees.length ? esc(d.assignees.join(", ")) : "nobody yet"}</dd>
        <dt>Labels</dt><dd>${d.labels.length ? esc(d.labels.join(", ")) : "none"}</dd>
        <dt>Comments</dt><dd>${esc(d.comments)}</dd>
        <dt>Opened / updated</dt><dd>${esc(when(d.created_at))} / ${esc(when(d.updated_at))}</dd></dl>`;
    } catch { box.innerHTML = errBox(null, "Couldn't reach the app's server."); }
  }

  async function loadStatus() {
    try { const r = await fetch("/api/github-issue", { headers: { Accept: "application/json" } }); status = r.ok ? await r.json() : { ok: false }; }
    catch { status = { ok: false }; }
  }
  async function loadRules(course) {
    try { const r = await fetch("/api/course-rule?course=" + encodeURIComponent(course), { headers: { Accept: "application/json" } }); rules = r.ok ? await r.json() : null; }
    catch { rules = null; }
  }

  function mount() {
    const v = window.GOLF_VIEW;
    const anchor = document.getElementById("taskPanel") || document.getElementById("rulePanel") || document.getElementById("emailPanel");
    if (!v || v.view !== "Level 2 course diagnostics" || !anchor || document.getElementById("issuePanel")) return;
    const id = (location.hash.match(/course\/([A-Za-z0-9]+)/) || [])[1];
    anchor.insertAdjacentHTML("afterend", panelHtml(v));
    lastFp = null; created = null; sync();
    const firstFp = fp();
    // The rule history arrives a moment later; add it to the draft only if nobody has edited the text yet.
    if (id && rulesFor !== id) { rulesFor = id; rules = null; loadRules(id).then(() => {
      if (document.getElementById("issuePanel") && rulesFor === id && !created && fp() === firstFp) resetText(); }); }
    ["isName", "isBody", "isPhrase"].forEach((i) => document.getElementById(i).addEventListener("input", () => {
      if (document.getElementById("isConfirm")) out(`<p class="sub2">Changed, so the confirmation was closed. Review and press Open issue again.</p>`);
      sync(); }));
    document.getElementById("isOk").addEventListener("change", sync);
    document.getElementById("isBtn").addEventListener("click", askConfirm);
    document.getElementById("isReset").addEventListener("click", resetText);
  }
  function resetText() {
    const d = draft(window.GOLF_VIEW);
    document.getElementById("isName").value = d.title; document.getElementById("isBody").value = d.body;
    document.getElementById("isOk").checked = false; sync();
  }
  function refresh() { const el = document.getElementById("isDest"); if (el) { el.innerHTML = destHtml(); sync(); } }

  loadStatus().then(refresh);
  new MutationObserver(mount).observe(main, { childList: true, subtree: true });
})();
