"""Vercel function: POST /api/explain - returns a plain-text AI explanation (SYNTHETIC DATA app)."""
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402

LIMITER = _core.RateLimiter(limit=6, window=60)


class handler(BaseHTTPRequestHandler):
    def _send(self, code: int, text: str) -> None:
        body = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        client = (self.headers.get("x-forwarded-for") or "unknown").split(",")[0].strip()
        if not LIMITER.allow(client):
            return self._send(429, "[AI busy] Too many questions in a minute. Wait a moment and try again.")
        n = int(self.headers.get("content-length") or 0)
        parsed = _core.parse_request(self.rfile.read(n) if 0 < n <= _core.MAX_CONTEXT_BYTES else b"")
        if not parsed:
            return self._send(400, "Bad request.")
        self._send(200, "".join(_core.generate(*parsed)))

    def do_GET(self):
        self._send(405, "Use POST.")
