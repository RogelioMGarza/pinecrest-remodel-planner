/* "Email this finding" on the course page (Level 2).
   Pre-fills an editable message from the course result app.js publishes in window.GOLF_VIEW (same period and values
   as the screen). Sending goes through this app's server route /api/send-email, which holds the Resend key, the fixed
   permitted recipient and the access phrase check. The page never sees the key or the full recipient address. */
(() => {
  "use strict";
  const main = document.getElementById("main");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n2 = (v) => (v === null || v === undefined ? "n/a" : Number(v).toFixed(2));
  const fmtDay = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

  const UNITS = { "Green slope": "%", "Sand area": " m²", "Lake on route": "%", "River in hole": " m", "Elevation (uphill +)": " ft", "Dogleg": "°", "Length vs par norm": " yd" };
  let status = null;          // GET /api/send-email
  let requestId = null;       // request marker = Resend Idempotency-Key; kept while the content is unchanged
  let sentFor = null;         // content fingerprint of the last accepted send

  function draft(v) {
    const c = v.course, p = v.period, holes = v.holes || [];
    const link = `${location.origin}/${location.hash.split("?")[0]}?from=${p.from}&to=${p.to}`;
    const must = holes.filter((h) => (c.holes_to_change || []).includes(h.hole));
    const off = holes.filter((h) => h.status && /off-tier|allowed/i.test(h.status));
    const [lo, hi] = c.target_band || [];
    const band = hi > 50 ? `${lo} and above` : lo > 0 ? `${lo}–${hi}` : `below ${hi}`;
    let subject, lines = [];
    if (c.course_difficulty === null) {
      subject = `Pinecrest remodel: ${c.name} can't be rated for this period`;
      lines.push(`${c.name} can't be rated for ${fmtDay(p.from)} – ${fmtDay(p.to)}: too few scores from some skill level. Widen the period to compare it.`);
    } else if (c.fits) {
      subject = `Pinecrest remodel: ${c.name} already fits its ${c.target_tier} target`;
      lines.push(`${c.name} (target ${c.target_tier}, band ${band}) has a Difficulty Index of ${n2(c.course_difficulty)} and already plays at its intended level. No hole changes are needed.`);
    } else {
      subject = `Pinecrest remodel: ${c.name} needs ${c.changes_needed} hole change${c.changes_needed === 1 ? "" : "s"} (${(c.holes_to_change || []).join(", ")})`;
      lines.push(`${c.name} (target ${c.target_tier}, band ${band}) has a Difficulty Index of ${n2(c.course_difficulty)} and does not fit its target. ` +
        `${c.changes_needed} hole change${c.changes_needed === 1 ? " is" : "s are"} needed:`);
      lines.push("");
      must.forEach((h) => lines.push(`- ${h.hole}: Difficulty Index ${n2(h.difficulty_index)}, so it plays ${h.tier} on an ${c.target_tier} course.`));
      const why = must.filter((h) => h.main_driver);
      if (why.length) {
        lines.push("");
        lines.push("Possible explanation (not proven):");
        why.forEach((h) => { const d = h.main_driver;
          lines.push(`- ${h.hole}'s most unusual feature is its ${d.feature.toLowerCase()} of ${d.value}${UNITS[d.feature] || ""} ` +
            `(${d.sd_vs_park_avg > 0 ? "+" : ""}${d.sd_vs_park_avg} SD vs the park average). This is an association in the data, not a measured cause; ` +
            "checking it needs a before/after comparison once the hole is changed."); });
      }
    }
    if (off.length) { lines.push(""); lines.push(`Allowed off-tier holes (up to ${c.max_off_tier_holes ?? 2} on this course): ${off.map((h) => `${h.hole} plays ${h.tier}`).join(", ")}.`); }
    const body = [
      "Hi,", "",
      `Finding from the Pinecrest Remodel Planner for ${fmtDay(p.from)} – ${fmtDay(p.to)}, all skill levels:`, "",
      "Observed:",
      ...lines, "",
      `Open this view: ${link}`, "",
      "Difficulty Index = average strokes over par, weighted equally across Beginner, Intermediate and Advanced players (needs at least 30 scores per level). " +
      "Tiers: Easy below 1.2, Medium 1.2–1.9, Hard 1.9 and above. Contract v1.0.",
      "SYNTHETIC DATA: players, scores and courses are generated to demonstrate the method.", "",
      "Sent from the Pinecrest Remodel Planner",
    ].join("\n");
    return { subject, body };
  }

  function setupNote() {
    if (!status) return `<p class="sub2">Checking the email settings…</p>`;
    if (!status.ok) return `<p class="em-warn">Email route not available on this copy of the app.</p>`;
    if (!status.configured) return `<p class="em-warn"><strong>Not configured yet, so nothing can be sent.</strong> Missing on the server: ${status.missing.map(esc).join(", ")}.</p>`;
    return `<p class="sub2">Configured. ${status.test_sender ? "Resend's test sender only delivers to the account owner's own address." : ""}</p>`;
  }

  function panelHtml(v) {
    const d = draft(v);
    return `<section class="section em" id="emailPanel" aria-labelledby="emTitle">
      <div class="section-head"><h2 id="emTitle">Email this finding</h2>
        <p>Pre-filled from this course and period. Edit it, review it, then send once. The recipient is fixed on the server.</p></div>
      <div id="emSetup">${setupNote()}</div>
      <form id="emForm" class="em-form" onsubmit="return false">
        <div class="em-row"><span class="em-k">From</span><span id="emFrom">${esc(status && status.from || "…")}</span></div>
        <div class="em-row"><span class="em-k">To</span><span id="emTo">${esc(status && status.to_masked || "not set")}</span></div>
        <div class="em-row"><span class="em-k">Source</span><span>${esc(v.course.name)} · ${esc(fmtDay(v.period.from))} – ${esc(fmtDay(v.period.to))} · Level 2 course diagnostics</span></div>
        <label for="emSubject">Subject</label>
        <input id="emSubject" maxlength="150" value="${esc(d.subject)}">
        <label for="emBody">Message</label>
        <textarea id="emBody" rows="16" maxlength="6000">${esc(d.body)}</textarea>
        <div class="em-send">
          <label for="emPhrase">Access phrase</label>
          <input id="emPhrase" type="password" autocomplete="off" placeholder="required to send">
          <label class="em-check"><input type="checkbox" id="emOk"> I reviewed the recipient, subject and message</label>
          <button type="button" id="emBtn" disabled>Send email</button>
          <button type="button" id="emReset" class="btn-ghost">Restore pre-filled text</button>
        </div>
        <p class="sub2">Request marker <code id="emReq"></code> · a retry with the same text reuses it, so Resend never sends a second copy.</p>
      </form>
      <div id="emOut" class="em-out" role="status" aria-live="polite"></div>
    </section>`;
  }

  const fp = () => JSON.stringify([document.getElementById("emSubject").value.trim(), document.getElementById("emBody").value.trim()]);
  let lastFp = null;
  function syncMarker() {
    const now = fp();
    if (now !== lastFp) { requestId = uuid(); lastFp = now; }
    document.getElementById("emReq").textContent = requestId;
  }
  function syncButton() {
    const ok = status && status.configured && document.getElementById("emOk").checked &&
      document.getElementById("emPhrase").value.length > 0 && fp() !== sentFor;
    document.getElementById("emBtn").disabled = !ok;
  }
  const out = (h) => { document.getElementById("emOut").innerHTML = h; };
  const errBox = (d, fallback) => `<div class="conn-result is-err"><p class="conn-title">✕ ${esc(d && d.error || fallback)}</p>` +
    (d && d.hint ? `<p class="conn-hint"><strong>How to fix:</strong> ${esc(d.hint)}</p>` : "") + `</div>`;

  // Step 2 of 3: show exactly what will be sent and where; nothing is sent until "Confirm and send".
  function askConfirm() {
    const subj = document.getElementById("emSubject").value.trim(), body = document.getElementById("emBody").value.trim();
    document.getElementById("emBtn").disabled = true;
    out(`<div class="conn-result em-confirm" role="alertdialog" aria-labelledby="emCfT">
      <p class="conn-title" id="emCfT">Send this email? Nothing has been sent yet.</p>
      <dl class="em-dl"><dt>From</dt><dd>${esc(status.from)}</dd><dt>To</dt><dd>${esc(status.to_masked)} (fixed on the server)</dd>
        <dt>Subject</dt><dd>${esc(subj)}</dd><dt>Message</dt><dd>${body.split("\n").length} lines, ${body.length} characters (shown in full above)</dd>
        <dt>Request marker</dt><dd><code>${esc(requestId)}</code></dd></dl>
      <button type="button" id="emConfirm">Confirm and send</button> <button type="button" id="emCancel" class="btn-ghost">Cancel</button></div>`);
    document.getElementById("emCancel").onclick = () => {
      out(`<div class="conn-result"><p class="conn-title">Cancelled. Nothing was sent.</p><p class="sub2">You can keep editing and send later.</p></div>`);
      syncButton(); document.getElementById("emBtn").focus();
    };
    document.getElementById("emConfirm").onclick = sendNow;
    document.getElementById("emConfirm").focus();
  }

  async function sendNow() {
    const v = window.GOLF_VIEW;
    const btn = document.getElementById("emBtn");
    syncMarker();
    btn.disabled = true; btn.textContent = "Sending…";
    out(`<p class="ai-wait">Sending through the app's server…</p>`);
    const payload = { subject: document.getElementById("emSubject").value.trim(), body: document.getElementById("emBody").value.trim(),
      request_id: requestId, context: { view: "course_" + (v.course.name || ""), course: v.course.name, period_from: v.period.from, period_to: v.period.to } };
    try {
      const res = await fetch("/api/send-email", { method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Action-Phrase": document.getElementById("emPhrase").value },
        body: JSON.stringify(payload) });
      let d = null; try { d = await res.json(); } catch { /* not JSON */ }
      if (res.ok && d && d.ok) {
        sentFor = fp();
        out(`<div class="conn-result is-ok"><p class="conn-title">✓ Accepted by Resend</p>
          <dl class="em-dl"><dt>Message ID</dt><dd><code>${esc(d.id)}</code></dd><dt>Request marker</dt><dd><code>${esc(d.request_id)}</code></dd>
          <dt>To</dt><dd>${esc(d.to_masked)}</dd><dt>Accepted at</dt><dd>${esc(d.accepted_at)} (UTC)</dd><dt>Subject</dt><dd>${esc(d.subject)}</dd></dl>
          <p class="conn-hint">Accepted is not the same as received: check the inbox, or read the status back from Resend.</p>
          <button type="button" id="emCheck" data-id="${esc(d.id)}">Check delivery status</button><div id="emCheckOut"></div></div>`);
        document.getElementById("emCheck").onclick = (e) => checkStatus(e.target.dataset.id);
      } else out(errBox(d, `The app's server answered with HTTP ${res.status}. Nothing is known to be sent.`));
    } catch {
      out(errBox({ error: "No answer from the app's server, so it's unknown whether the email was sent.",
        hint: "Check the inbox first. If nothing arrived, press Send again with the same text: the same request marker prevents a duplicate." }));
    } finally {
      btn.textContent = "Send email"; syncButton();
    }
  }

  async function checkStatus(id) {
    const box = document.getElementById("emCheckOut");
    box.innerHTML = `<p class="ai-wait">Reading the message back from Resend…</p>`;
    try {
      const res = await fetch("/api/send-email?id=" + encodeURIComponent(id), { headers: { Accept: "application/json" } });
      const d = await res.json();
      if (res.ok && d.ok) {
        const same = d.text && d.text.trim() === document.getElementById("emBody").value.trim();
        box.innerHTML = `<dl class="em-dl"><dt>Last event</dt><dd><strong>${esc(d.last_event || "unknown")}</strong></dd>
          <dt>Created</dt><dd>${esc(d.created_at)}</dd><dt>Stored subject</dt><dd>${esc(d.subject)}</dd>
          <dt>Stored text</dt><dd>${d.text ? (same ? "✓ identical to the reviewed message" : "✕ differs from the text in the form") : "not returned"}</dd></dl>`;
      } else box.innerHTML = errBox(d, "Couldn't read the status.");
    } catch { box.innerHTML = errBox(null, "Couldn't reach the app's server."); }
  }

  async function loadStatus() {
    try { const r = await fetch("/api/send-email", { headers: { Accept: "application/json" } }); status = r.ok ? await r.json() : { ok: false }; }
    catch { status = { ok: false }; }
  }

  function mount() {
    const v = window.GOLF_VIEW, anchor = main.querySelector(".ai-row");
    if (!v || v.view !== "Level 2 course diagnostics" || !anchor || document.getElementById("emailPanel")) return;
    anchor.insertAdjacentHTML("afterend", panelHtml(v));
    lastFp = null; sentFor = null; syncMarker(); syncButton();
    ["emSubject", "emBody", "emPhrase", "emOk"].forEach((id) => document.getElementById(id).addEventListener("input", () => {
      if (document.getElementById("emConfirm")) out(`<p class="sub2">Text changed, so the confirmation was closed. Review and press Send email again.</p>`);
      syncMarker(); syncButton(); }));
    document.getElementById("emOk").addEventListener("change", syncButton);
    document.getElementById("emBtn").addEventListener("click", askConfirm);
    document.getElementById("emReset").addEventListener("click", () => {
      const d = draft(window.GOLF_VIEW);
      document.getElementById("emSubject").value = d.subject; document.getElementById("emBody").value = d.body;
      document.getElementById("emOk").checked = false; syncMarker(); syncButton();
    });
  }
  function refreshSetup() {
    const s = document.getElementById("emSetup");
    if (!s) return;
    s.innerHTML = setupNote();
    document.getElementById("emFrom").textContent = status && status.from || "…";
    document.getElementById("emTo").textContent = status && status.to_masked || "not set";
    syncButton();
  }

  loadStatus().then(refreshSetup);
  new MutationObserver(mount).observe(main, { childList: true });
})();
