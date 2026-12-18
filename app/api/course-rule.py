"""Vercel function /api/course-rule
  GET ?course=C2  -> stored max_off_tier_holes, revision and recent changes (read-only)
  POST            -> save one reviewed change; needs the X-Action-Phrase header (ACTION_PASSPHRASE)"""
import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402
import _rules  # noqa: E402

SAVE_LIMIT = _core.RateLimiter(limit=5, window=600)
READ_LIMIT = _core.RateLimiter(limit=60, window=60)


def public_key() -> str:
    """The publishable key the page already uses (config.js); read-only RPCs only."""
    try:
        with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.js"), encoding="utf-8") as f:
            m = re.search(r'key:\s*"([^"]+)"', f.read())
            return m.group(1) if m else ""
    except OSError:
        return ""


class handler(BaseHTTPRequestHandler):
    def _json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _client(self) -> str:
        return (self.headers.get("x-forwarded-for") or "unknown").split(",")[0].strip()

    def do_GET(self):
        if not READ_LIMIT.allow(self._client()):
            return self._json(429, {"ok": False, "code": "rate_limited", "error": "Too many requests. Wait a moment."})
        q = parse_qs(urlparse(self.path).query)
        self._json(*_rules.read((q.get("course") or [""])[0], public_key()))

    def do_POST(self):
        if not SAVE_LIMIT.allow(self._client()):
            return self._json(429, {"ok": False, "code": "rate_limited", "error": "At most 5 saves per 10 minutes. Nothing was saved."})
        n = int(self.headers.get("content-length") or 0)
        self._json(*_rules.save(self.rfile.read(n) if 0 < n <= 8000 else b"", self.headers.get("x-action-phrase") or ""))
