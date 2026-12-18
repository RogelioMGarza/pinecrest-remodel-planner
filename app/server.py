"""
Local dev server for the Pinecrest Remodel Planner (SYNTHETIC DATA) with "Explain with AI".

- Serves the static app from this folder.
- GET /api/ai-status and POST /api/explain use the shared logic in api/_core.py
  (the same code the Vercel functions api/ai-status.py and api/explain.py run online).

Keys/settings come from the environment or a git-ignored `.env` next to this file:
  AI_PROVIDER=groq|ollama|anthropic   GROQ_API_KEY=...   OLLAMA_MODEL=...   ANTHROPIC_API_KEY=...
Run:  python server.py   (then open http://localhost:5173). Listens on 127.0.0.1 only.
"""
from __future__ import annotations

import json
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", "5173"))


def load_dotenv(path: Path) -> None:
    """Minimal .env reader (KEY=VALUE lines); never overrides variables already set."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        if v.strip():
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


load_dotenv(ROOT / ".env")
sys.path.insert(0, str(ROOT / "api"))
import _core  # noqa: E402  (after .env so it sees the settings)

BLOCKED = {".env", "server.py"}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_head(self):
        path = self.path.split("?")[0].lstrip("/").lower()
        if path in BLOCKED or path.startswith("api/"):   # never serve secrets or server code
            self.send_error(404)
            return None
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/ai-status"):
            return self._json(200, _core.status())
        if self.path.startswith("/api/course-rule"):       # same logic as the Vercel function api/course-rule.py
            import _rules, re
            from urllib.parse import parse_qs, urlparse
            m = re.search(r'key:\s*"([^"]+)"', (ROOT / "config.js").read_text(encoding="utf-8"))
            q = parse_qs(urlparse(self.path).query)
            return self._json(*_rules.read((q.get("course") or [""])[0], m.group(1) if m else ""))
        if self.path.startswith("/api/trello-card"):       # same logic as the Vercel function api/trello-card.py
            import _trello
            from urllib.parse import parse_qs, urlparse
            q = parse_qs(urlparse(self.path).query)
            return self._json(*_trello.lookup(q["id"][0])) if q.get("id") else self._json(200, _trello.status())
        if self.path.startswith("/api/guide-result"):     # same logic as api/guide-result.py
            import _guide
            from urllib.parse import parse_qs, urlparse
            return self._json(*_guide.read_results(parse_qs(urlparse(self.path).query)))
        if self.path.startswith("/api/suggest"):
            import _suggest
            from urllib.parse import parse_qs, urlparse
            q = parse_qs(urlparse(self.path).query)
            return self._json(200, _suggest.suggest(float((q.get("threshold") or [_suggest.THRESHOLD])[0]), (q.get("fresh") or ["0"])[0] == "1"))
        if self.path.startswith("/api/github-issue"):      # same logic as the Vercel function api/github-issue.py
            import _github
            from urllib.parse import parse_qs, urlparse
            q = parse_qs(urlparse(self.path).query)
            return self._json(*_github.lookup(q["number"][0])) if q.get("number") else self._json(200, _github.status())
        if self.path.startswith("/api/send-email"):             # same logic as the Vercel function api/send-email.py
            import _mail
            from urllib.parse import parse_qs, urlparse
            q = parse_qs(urlparse(self.path).query)
            return self._json(*(_mail.lookup(q["id"][0]) if q.get("id") else (200, _mail.status())))
        return super().do_GET()

    def do_POST(self):
        if self.path.startswith("/api/course-rule"):
            import _rules
            n = int(self.headers.get("Content-Length", "0") or 0)
            return self._json(*_rules.save(self.rfile.read(n) if 0 < n <= 8000 else b"", self.headers.get("X-Action-Phrase") or ""))
        if self.path.startswith("/api/suggest"):            # same logic as the Vercel function api/suggest.py
            import _suggest
            n = int(self.headers.get("Content-Length", "0") or 0)
            return self._json(*_suggest.decide(self.rfile.read(n) if 0 < n <= 40000 else b"", self.headers.get("X-Action-Phrase") or ""))
        if self.path.startswith("/api/ask"):                # same logic as the Vercel function api/ask.py
            import _ask
            n = int(self.headers.get("Content-Length", "0") or 0)
            return self._json(*_ask.ask(self.rfile.read(n) if 0 < n <= 20000 else b""))
        if self.path.startswith("/api/github-issue"):
            import _github
            n = int(self.headers.get("Content-Length", "0") or 0)
            return self._json(*_github.create(self.rfile.read(n) if 0 < n <= 40000 else b"", self.headers.get("X-Action-Phrase") or ""))
        if self.path.startswith("/api/trello-card"):
            import _trello
            n = int(self.headers.get("Content-Length", "0") or 0)
            return self._json(*_trello.create(self.rfile.read(n) if 0 < n <= 20000 else b"", self.headers.get("X-Action-Phrase") or ""))
        if self.path.startswith("/api/send-email"):
            import _mail
            n = int(self.headers.get("Content-Length", "0") or 0)
            status, body = _mail.send(self.rfile.read(n) if 0 < n <= 20000 else b"", self.headers.get("X-Action-Phrase") or "")
            return self._json(status, body)
        if self.path.startswith("/api/guide-check"):       # same logic as the Vercel function api/guide-check.py
            import _guide
            n = int(self.headers.get("Content-Length", "0") or 0)
            status, body = _guide.guide_check(self.rfile.read(n) if 0 < n <= 8000 else b"")
            return self._json(status, body)
        if self.path.startswith("/api/n8n-test"):          # same handler logic as the Vercel function
            n = int(self.headers.get("Content-Length", "0") or 0)
            status, body = _core.n8n_greet(self.rfile.read(n) if 0 < n <= 2000 else b"")
            return self._json(status, body)
        if not self.path.startswith("/api/explain"):
            return self._json(404, {"error": "not found"})
        n = int(self.headers.get("Content-Length", "0") or 0)
        parsed = _core.parse_request(self.rfile.read(n) if 0 < n <= _core.MAX_CONTEXT_BYTES else b"")
        if not parsed:
            return self._json(400, {"error": "Bad request."})
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.end_headers()
        try:
            for text in _core.generate(*parsed):     # stream chunks to the browser as they arrive
                self.wfile.write(text.encode("utf-8"))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass  # user pressed Stop / closed the panel

    def log_message(self, fmt, *args):  # quieter console: only API calls and errors
        if "/api/" in str(args[0] if args else "") or fmt.startswith("code "):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    s = _core.status()
    print(f"Pinecrest Remodel Planner on http://localhost:{PORT}  - AI: {s['provider']} "
          f"{s.get('model') or ''} (ready: {s['configured']})")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
