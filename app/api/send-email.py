"""Vercel function /api/send-email
  GET              -> is email configured? masked recipient and sender (never the key or access phrase)
  GET ?id=<id>     -> fresh read of a sent message from Resend (delivery status + stored content)
  POST             -> send one reviewed message; needs the X-Action-Phrase header (ACTION_PASSPHRASE)"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402
import _mail  # noqa: E402

SEND_LIMIT = _core.RateLimiter(limit=3, window=600)
READ_LIMIT = _core.RateLimiter(limit=30, window=60)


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
        if q.get("id"):
            return self._json(*_mail.lookup(q["id"][0]))
        return self._json(200, _mail.status())

    def do_POST(self):
        if not SEND_LIMIT.allow(self._client()):
            return self._json(429, {"ok": False, "code": "rate_limited", "error": "At most 3 emails per 10 minutes. Nothing was sent."})
        n = int(self.headers.get("content-length") or 0)
        status, body = _mail.send(self.rfile.read(n) if 0 < n <= 20000 else b"", self.headers.get("x-action-phrase") or "")
        self._json(status, body)
