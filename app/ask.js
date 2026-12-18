/* "Ask your data" chat. The page sends only the question and the recent chat; the server (/api/ask) adds the context,
   instructions and a KPI table built from the database, and calls the AI with a key the browser never sees.
   Hidden unless /api/ai-status says the AI is available. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const history = [];
  const SUGGEST = ["Which course needs the fewest hole changes?", "What is Canyon's Difficulty Index this season?", "And in the last 6 months?"];

  function mountPanel() {
    const main = document.getElementById("main");
    if (!main || document.getElementById("askPanel")) return;
    main.insertAdjacentHTML("afterend", `<section class="wrap conn" id="askPanel" aria-labelledby="askTitle">
      <div class="conn-card">
        <h2 id="askTitle">Ask your data</h2>
        <p class="sub">Answers only about course difficulty, fit, hole changes, off-tier holes and rounds played (Nov 2025 – Oct 2026), from the same database as the dashboard. Anything else is declined. Synthetic data.</p>
        <div id="askLog" class="ask-log" role="log" aria-live="polite"></div>
        <form id="askForm" class="conn-form" autocomplete="off">
          <label for="askQ">Your question</label>
          <input id="askQ" type="text" maxlength="400" placeholder="e.g. ${esc(SUGGEST[0])}" required>
          <button id="askBtn" type="submit">Ask</button>
          <button id="askClear" type="button" class="btn-ghost">Clear chat</button>
        </form>
        <p class="sub2">Try: ${SUGGEST.map((s) => `<button type="button" class="ask-sug btn-ghost">${esc(s)}</button>`).join(" ")}</p>
      </div></section>`);
    const log = document.getElementById("askLog"), q = document.getElementById("askQ"), btn = document.getElementById("askBtn");
    const add = (role, text, cls = "") => {
      log.insertAdjacentHTML("beforeend", `<div class="ask-msg ask-${role} ${cls}"><span class="ask-who">${role === "user" ? "You" : "Data assistant"}</span><p>${esc(text)}</p></div>`);
      log.scrollTop = log.scrollHeight;
    };
    async function send(question) {
      question = question.trim();
      if (!question) return;
      add("user", question); q.value = ""; btn.disabled = true;
      add("assistant", "Thinking…", "ask-wait");
      let d = null;
      try {
        const r = await fetch("/api/ask", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ question, history: history.slice(-3) }) });
        try { d = await r.json(); } catch { /* not JSON */ }
        if (!r.ok && !(d && d.error)) d = { error: `The server answered with HTTP ${r.status}.` };
      } catch { d = { error: "Couldn't reach the app's server." }; }
      log.querySelector(".ask-wait")?.remove();
      if (d && d.ok) { d.answer = d.answer.replace(/\*\*(.+?)\*\*/g, "$1"); add("assistant", d.answer); history.push({ role: "user", content: question }, { role: "assistant", content: d.answer }); }
      else add("assistant", (d && d.error) || "Something went wrong.", "ask-err");
      btn.disabled = false; q.focus();
    }
    document.getElementById("askForm").addEventListener("submit", (e) => { e.preventDefault(); send(q.value); });
    document.getElementById("askClear").addEventListener("click", () => { history.length = 0; log.innerHTML = ""; q.focus(); });
    document.querySelectorAll(".ask-sug").forEach((b) => b.addEventListener("click", () => send(b.textContent)));
  }

  fetch("/api/ai-status", { headers: { Accept: "application/json" } })
    .then((r) => (r.ok ? r.json() : null)).then((s) => { if (s && s.available) mountPanel(); }).catch(() => {});
})();
