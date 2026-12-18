/* "Test connection" for the n8n greeting workflow.
   The browser only talks to this app's own server route (/api/n8n-test). That route reads the n8n
   webhook URL and secret from server-side environment variables, so neither ever reaches the page. */
(() => {
  "use strict";
  const form = document.getElementById("connForm");
  const input = document.getElementById("connName");
  const btn = document.getElementById("connBtn");
  const out = document.getElementById("connResult");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function show(kind, title, detail = "", hint = "") {
    const icon = { ok: "✓", err: "✕", busy: "…" }[kind];
    out.className = `conn-result is-${kind}`;
    out.innerHTML = `<p class="conn-title"><span class="conn-icon" aria-hidden="true">${icon}</span>${esc(title)}</p>` +
      (detail ? `<p class="conn-detail">${detail}</p>` : "") +
      (hint ? `<p class="conn-hint"><strong>How to fix:</strong> ${esc(hint)}</p>` : "");
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const projectName = input.value.trim();
    if (!projectName) {
      show("err", "Enter a project name first.");
      input.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = "Testing…";
    show("busy", "Contacting n8n through the app's server…");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 35000);
    try {
      const res = await fetch("/api/n8n-test", {
        method: "POST", signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ projectName }),
      });
      let data = null;
      try { data = await res.json(); } catch { /* not JSON: handled below */ }
      if (res.ok && data && data.ok) {
        const t = data.latency_ms < 1000 ? `${data.latency_ms} ms` : `${(data.latency_ms / 1000).toFixed(1)} s`;
        show("ok", `Connected: n8n answered in ${t}`,
          `<span class="conn-label">Greeting for “${esc(data.projectName)}”</span><q>${esc(data.greeting)}</q>`);
      } else if (data && data.error) {
        show("err", data.error, "", data.hint || "");
      } else if (res.status === 404 || res.status === 405) {
        show("err", "This copy of the app has no server route for the n8n test.",
          "", "Run the local server (python server.py) or deploy the api/ folder to Vercel.");
      } else {
        show("err", `The app's server answered with HTTP ${res.status}.`, "", "Check the server logs (local terminal or Vercel > Logs).");
      }
    } catch (err) {
      if (err.name === "AbortError") show("err", "No answer after 35 seconds.", "", "n8n or the network is too slow. Try again, or check n8n > Executions.");
      else show("err", "Couldn't reach the app's server.", "", "Check your internet connection, or that the local server is running.");
    } finally {
      clearTimeout(timer);
      btn.disabled = false;
      btn.textContent = "Test connection";
    }
  });
})();
