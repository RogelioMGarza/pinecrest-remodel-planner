/* "AI suggestions" card on the overview. On every load the server checks the rule; if it fires, Claude proposes ONE of the
   app's actions with a draft. Nothing runs until a person types their name and the access phrase and presses Approve.
   Reject records the decision and runs nothing. Keys stay on the server (/api/suggest). */
(() => {
  "use strict";
  const main = document.getElementById("main");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const when = (t) => (t ? new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "");
  const LABEL = { email: "Send an email", numeric_change: "Change the course rule (saved number)", trello_task: "Create a Trello task", github_issue: "Open a GitHub issue" };
  let data = null, loading = false, decided = null;
  const params = () => { const t = new URLSearchParams(location.search).get("threshold"); return t ? "&threshold=" + encodeURIComponent(t) : ""; };

  async function load(fresh) {
    loading = true; decided = null; render();
    try { const r = await fetch(`/api/suggest?fresh=${fresh ? 1 : 0}${params()}`, { headers: { Accept: "application/json" } }); data = await r.json(); }
    catch { data = { ok: false, error: "Couldn't reach the app's server." }; }
    loading = false; render();
  }

  function draftFields(p) {
    const d = p.draft;
    const f = (id, label, v, rows) => `<label for="${id}">${label}</label>` +
      (rows ? `<textarea id="${id}" rows="${rows}">${esc(v)}</textarea>` : `<input id="${id}" value="${esc(v)}">`);
    if (p.action === "email") return f("sgA", "Subject", d.subject) + f("sgB", "Body", d.body, 9);
    if (p.action === "trello_task") return f("sgA", "Card title", d.title) + f("sgB", "Description (Markdown)", d.description, 9);
    if (p.action === "github_issue") return f("sgA", "Issue title", d.title) + f("sgB", "Body (Markdown)", d.body, 11);
    return f("sgA", `New allowed off-tier holes (now ${esc(p.expected_value)})`, d.new_value) + f("sgB", "Reason", d.reason, 3);
  }
  function readDraft(p) {
    const a = document.getElementById("sgA").value.trim(), b = document.getElementById("sgB").value.trim();
    if (p.action === "email") return { subject: a, body: b };
    if (p.action === "trello_task") return { title: a, description: b };
    if (p.action === "github_issue") return { title: a, body: b };
    return { new_value: Number(a), reason: b };
  }

  function findingHtml(f) {
    return `<dl class="em-dl"><dt>Rule fired</dt><dd><strong>${esc(f.course)}</strong> (target ${esc(f.target)}, band ${esc(f.band)})</dd>
      <dt>Full season</dt><dd>Difficulty Index ${esc(f.season_index)} · ${esc(f.season_gap)} outside the band</dd>
      <dt>Latest 3 months</dt><dd>Difficulty Index ${esc(f.latest_index)} (${f.change_pct > 0 ? "+" : ""}${esc(f.change_pct)}%) · ${esc(f.latest_gap)} outside the band</dd>
      <dt>Drift</dt><dd>${esc(f.drift)} further from target (limit ${esc(data.threshold)}) · holes to change: ${esc((f.holes_to_change || []).join(", ") || "none")}</dd></dl>`;
  }
  function recentHtml() {
    const r = data && data.recent || [];
    if (!r.length) return `<p class="sub2">Decision record: none yet.</p>`;
    return `<details class="tableview"><summary>Decision record (last ${r.length}, stored in Supabase)</summary><div class="tscroll"><table>
      <thead><tr><th>When</th><th>Who</th><th>Decision</th><th>Action</th><th>Course</th><th>Result</th></tr></thead><tbody>${r.map((x) =>
      `<tr><td>${esc(when(x.decided_at))}</td><td>${esc(x.decided_by)}</td><td>${esc(x.decision)}</td><td>${esc(LABEL[x.action] || x.action)}</td><td>${esc(x.course)}</td>
       <td>${x.result ? esc(x.result.url || (x.result.number ? "#" + x.result.number : "") || x.result.id || (x.result.change_id ? "change #" + x.result.change_id : "done")) : "nothing run"}</td></tr>`).join("")}</tbody></table></div></details>`;
  }

  function body() {
    if (loading) return `<p class="ai-wait">Checking the rule${data ? "" : " and asking the AI for a proposal"}…</p>`;
    if (!data || !data.ok) return `<p class="em-warn">${esc(data && data.error || "Suggestions unavailable.")}</p>`;
    if (!data.triggered) return `<p>✓ Nothing needs attention: the rule didn't fire for any rated course.</p>` + recentHtml();
    const f = data.finding;
    if (data.handled && !decided) return findingHtml(f) + `<p>Already handled: <strong>${esc(data.handled.decision)}</strong> by ${esc(data.handled.decided_by)} on ${esc(when(data.handled.decided_at))} (${esc(LABEL[data.handled.action])}).</p>
      <button type="button" id="sgFresh" class="btn-ghost">Ask the AI for a new proposal</button>` + recentHtml();
    if (data.proposal_error) return findingHtml(f) + `<p class="em-warn">${esc(data.proposal_error)}</p>` + recentHtml();
    const p = data.proposal;
    if (decided) return findingHtml(f) + decided + `<button type="button" id="sgFresh" class="btn-ghost">Ask the AI for a new proposal</button>` + recentHtml();
    return findingHtml(f) + `
      <div class="sg-prop"><p><strong>AI proposes:</strong> ${esc(LABEL[p.action])}</p><p class="sub2">${esc(p.why)}</p></div>
      <form class="em-form" onsubmit="return false">${draftFields(p)}
        <div class="em-send">
          <label for="sgWho">Your name (recorded with the decision)</label><input id="sgWho" maxlength="60" autocomplete="name">
          <label for="sgPhrase">Access phrase</label><input id="sgPhrase" type="password" autocomplete="off">
          <button type="button" id="sgApprove">Approve and run</button>
          <button type="button" id="sgReject" class="btn-ghost">Reject</button>
        </div>
        <p class="sub2">Proposal <code>${esc(p.proposal_id)}</code> · ${esc(p.model)} · nothing has run. Approve runs exactly this draft once; Reject runs nothing. Both are recorded.</p>
      </form><div id="sgOut" role="status" aria-live="polite"></div>` + recentHtml();
  }

  function render() {
    const el = document.getElementById("sgBody");
    if (!el) return;
    el.innerHTML = body();
    const fr = document.getElementById("sgFresh"); if (fr) fr.onclick = () => load(true);
    const ap = document.getElementById("sgApprove"); if (ap) ap.onclick = () => decide("approved");
    const rj = document.getElementById("sgReject"); if (rj) rj.onclick = () => decide("rejected");
  }

  async function decide(decision) {
    const p = data.proposal, out = document.getElementById("sgOut");
    const who = document.getElementById("sgWho").value.trim(), phrase = document.getElementById("sgPhrase").value;
    if (who.length < 2 || !phrase) { out.innerHTML = `<p class="em-warn">Type your name and the access phrase first.</p>`; return; }
    if (decision === "approved" && !confirm(`Run "${LABEL[p.action]}" now with this draft?`)) return;
    document.getElementById("sgApprove").disabled = document.getElementById("sgReject").disabled = true;
    out.innerHTML = `<p class="ai-wait">${decision === "approved" ? "Running the approved action…" : "Recording the rejection…"}</p>`;
    let d = null;
    try {
      const r = await fetch("/api/suggest", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-Action-Phrase": phrase },
        body: JSON.stringify({ proposal_id: p.proposal_id, decision, decided_by: who, action: p.action, draft: readDraft(p), why: p.why,
          finding: data.finding, model: p.model, expected_value: p.expected_value, expected_revision: p.expected_revision }) });
      d = await r.json();
    } catch { d = { ok: false, error: "No answer from the app's server. Check the decision record before trying again." }; }
    if (!d || !d.ok) {
      out.innerHTML = `<div class="conn-result is-err"><p class="conn-title">✕ ${esc(d && d.error || "Failed.")}</p>${d && d.hint ? `<p class="conn-hint">${esc(d.hint)}</p>` : ""}</div>`;
      document.getElementById("sgApprove").disabled = document.getElementById("sgReject").disabled = false; return;
    }
    const res = d.result || {}, link = res.url || "";
    decided = `<div class="conn-result ${decision === "approved" ? "is-ok" : ""}"><p class="conn-title">${decision === "approved" ? "✓ Approved and run" : "Rejected. Nothing was run."}</p>
      <dl class="em-dl"><dt>Recorded</dt><dd>${esc(d.log.decision)} by ${esc(d.log.decided_by)} on ${esc(when(d.log.decided_at))} (log #${esc(d.log.log_id)})</dd>
      ${decision === "approved" ? `<dt>Result</dt><dd>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a>` : esc(res.id || (res.change_id ? "change #" + res.change_id : res.status || "done"))}${res.to_masked ? " · to " + esc(res.to_masked) : ""}</dd>` : ""}</dl></div>`;
    try { const r = await fetch(`/api/suggest?fresh=0${params()}`, { headers: { Accept: "application/json" } }); const nd = await r.json(); if (nd.ok) data.recent = nd.recent; } catch { /* keep */ }
    render();
  }

  function mount() {
    const v = window.GOLF_VIEW;
    if (!v || v.view !== "Level 1 overview" || document.getElementById("sgPanel")) return;
    const anchor = main.querySelector(".tiles");
    if (!anchor) return;
    anchor.insertAdjacentHTML("afterend", `<section class="section em" id="sgPanel" aria-labelledby="sgTitle">
      <div class="section-head"><h2 id="sgTitle">AI suggestions</h2>
        <p>Rule checked on every load: a course whose latest 3 months (Aug–Oct 2026) sit outside its target band and drifted more than ${esc(new URLSearchParams(location.search).get("threshold") || "0.03")} strokes further from it than over the full season. The AI proposes one action; it only runs if you approve.</p></div>
      <div id="sgBody"></div></section>`);
    if (data && !loading) render(); else if (!loading) load(false); else render();
  }
  new MutationObserver(mount).observe(main, { childList: true });
})();
