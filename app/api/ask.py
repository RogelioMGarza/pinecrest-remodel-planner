"""Vercel function /api/ask
  POST {question, history[]} -> {answer}. The server adds the context, instructions and KPI table; the key stays here."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _ask  # noqa: E402
import _core  # noqa: E402

LIMIT = _core.RateLimiter(limit=10, window=60)


class handler(BaseHTTPRequestHandler):
    def _json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if not LIMIT.allow((self.headers.get("x-forwarded-for") or "unknown").split(",")[0].strip()):
            return self._json(429, {"ok": False, "error": "Too many questions. Wait a minute."})
        n = int(self.headers.get("content-length") or 0)
        self._json(*_ask.ask(self.rfile.read(n) if 0 < n <= 20000 else b""))
