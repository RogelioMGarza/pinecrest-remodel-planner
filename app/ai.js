/* "Explain with AI" for the Pinecrest Remodel Planner.
   Talks to /api/ai-status and /api/explain (server.py locally, Python functions on Vercel).
   If those endpoints don't answer, the buttons stay hidden. The browser never holds an API key.
   app.js publishes what is on screen in window.GOLF_VIEW = { view, period, ... }. */
(() => {
  "use strict";
  const TERM_HELP = {
    difficulty_index: "Hole/Course Difficulty Index",
    course_fits: "Course fits its level",
    changes_needed: "Changes needed",
    off_tier: "Off-tier holes",
    holes_rated: "Holes rated (30-score rule)",
    main_driver: "Main driver",
    level_gap: "Beginner − Advanced gap",
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // tiny, safe markdown: escape first, then **bold**, "- " bullets, paragraphs, Caveat/Next step lines
  function render(md) {
    const lines = esc(md).split(/\r?\n/);
    let html = "", list = false;
    const inline = (t) => t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    for (const raw of lines) {
      const line = raw.trim();
      if (/^[-•*] /.test(line)) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(line.slice(2))}</li>`; continue; }
      if (list) { html += "</ul>"; list = false; }
      if (!line) continue;
      const cls = /^Caveat:/i.test(line) ? "ai-caveat" : /^Next step:/i.test(line) ? "ai-next" : /^\[AI /.test(line) ? "ai-err" : "";
      html += `<p${cls ? ` class="${cls}"` : ""}>${inline(line)}</p>`;
    }
    return html + (list ? "</ul>" : "");
  }

  // ---------- panel ----------
  const panel = document.createElement("aside");
  panel.id = "aiPanel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "aiTitle");
  panel.hidden = true;
  panel.innerHTML = `
    <div class="ai-head">
      <div><strong id="aiTitle">AI explanation</strong><span class="ai-sub" id="aiSubject"></span></div>
      <button type="button" class="ai-x" id="aiClose" aria-label="Close explanation">✕</button>
    </div>
    <p class="ai-note" id="aiNote">AI-generated from the numbers on this screen and the KPI contract. Synthetic data. Check it against the charts before acting.</p>
    <div class="ai-body" id="aiBody" aria-live="polite"></div>
    <form class="ai-ask" id="aiAsk">
      <label for="aiQ" class="sr">Ask a follow-up question</label>
      <input id="aiQ" type="text" maxlength="500" placeholder="Ask a follow-up about this screen…" autocomplete="off">
      <button type="submit" id="aiSend">Ask</button>
      <button type="button" id="aiStop" hidden>Stop</button>
    </form>`;
  document.body.appendChild(panel);
  const $ = (id) => document.getElementById(id);
  let ctrl = null, lastTrigger = null;

  function open(subject) {
    $("aiSubject").textContent = subject || "";
    panel.hidden = false;
    $("aiClose").focus();
  }
  function close() {
    if (ctrl) ctrl.abort();
    panel.hidden = true;
    if (lastTrigger) lastTrigger.focus();
  }
  $("aiClose").onclick = close;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) close(); });
  window.addEventListener("hashchange", () => { if (!panel.hidden) close(); });

  async function ask(topic, subject, extra = {}) {
    const view = window.GOLF_VIEW;
    if (!view) return;
    if (ctrl) ctrl.abort();
    ctrl = new AbortController();
    open(subject);
    const body = $("aiBody");
    body.innerHTML = `<p class="ai-wait">Thinking about ${esc(subject || "this screen")}…</p>`;
    $("aiSend").disabled = true; $("aiStop").hidden = false;
    let text = "";
    try {
      const res = await fetch("/api/explain", {
        method: "POST", signal: ctrl.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic, question: extra.question || "", context: { ...view, ...(extra.term ? { term: extra.term } : {}) } }),
      });
      if (!res.body) throw new Error(`The AI server answered ${res.status}.`);
      if (!res.ok && res.status !== 429) throw new Error(`The AI server answered ${res.status}.`);
      const reader = res.body.getReader(), dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += dec.decode(value, { stream: true });
        body.innerHTML = render(text);
      }
      if (!text.trim()) body.innerHTML = `<p class="ai-err">No answer came back. Try again.</p>`;
    } catch (e) {
      if (e.name === "AbortError") body.innerHTML = render(text) + `<p class="ai-wait">Stopped.</p>`;
      else body.innerHTML = `<p class="ai-err">Couldn't get an answer from the app's AI service (${esc(e.message)}). Try again in a moment.</p>`;
    } finally {
      ctrl = null; $("aiSend").disabled = false; $("aiStop").hidden = true;
    }
  }
  $("aiStop").onclick = () => ctrl && ctrl.abort();
  $("aiAsk").onsubmit = (e) => {
    e.preventDefault();
    const q = $("aiQ").value.trim();
    if (!q) return;
    $("aiQ").value = "";
    ask("followup", "your question", { question: q });
  };

  // ---------- buttons (delegated; app.js renders them with data-ai) ----------
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ai]");
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    lastTrigger = b;
    const topic = b.getAttribute("data-ai");
    const term = b.getAttribute("data-term");
    const subject = b.getAttribute("data-subject") || (term ? TERM_HELP[term] || term : "");
    ask(topic, subject, term ? { term: { key: term, label: TERM_HELP[term] || term, shown_value: b.getAttribute("data-value") || null } } : {});
  }, true);

  // ---------- availability ----------
  fetch("/api/ai-status").then((r) => (r.ok ? r.json() : null)).then((s) => {
    if (!s || !s.available) return;
    document.body.classList.add("ai-on");
    const name = String(s.model || "").split("/").pop();
    const who = s.provider === "ollama" ? `${name || "a local model"}, running on this computer via Ollama (free, nothing leaves your machine)`
      : s.provider === "groq" ? `${name || "an open model"}, an open AI model hosted by Groq` : `Claude (${name})`;
    $("aiNote").textContent = `AI explanation written by ${who}, using only the numbers on this screen and the KPI definitions. Synthetic data. AI can make mistakes, so check it against the charts before acting.`;
    if (!s.configured) document.body.classList.add("ai-nokey");
  }).catch(() => { /* static hosting: no AI */ });
})();
