"""Vercel function: POST /api/guide-check - asks the n8n AI Agent to apply the project guide's rules to the selected hole.
The webhook URL and secret are read from server-side environment variables (see _guide.py)."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402
import _guide  # noqa: E402

LIMITER = _core.RateLimiter(limit=5, window=60)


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
        client = (self.headers.get("x-forwarded-for") or "unknown").split(",")[0].strip()
        if not LIMITER.allow(client):
            return self._json(429, {"ok": False, "code": "rate_limited", "error": "Too many checks in a minute. Wait a moment and try again."})
        n = int(self.headers.get("content-length") or 0)
        status, body = _guide.guide_check(self.rfile.read(n) if 0 < n <= 8000 else b"")
        self._json(status, body)

    def do_GET(self):
        self._json(405, {"ok": False, "error": "Use POST."})
