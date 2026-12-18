"""Vercel function /api/github-issue
  GET              -> is GitHub configured? repository, Issues on/off, token type and expiry (never the token)
  GET ?number=<n>  -> fresh read of an opened issue (title, body, state, assignees, labels, comments)
  POST             -> open one reviewed issue in the permitted repository; needs the X-Action-Phrase header (ACTION_PASSPHRASE)"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402
import _github  # noqa: E402

CREATE_LIMIT = _core.RateLimiter(limit=3, window=600)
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
        if q.get("number"):
            return self._json(*_github.lookup(q["number"][0]))
        return self._json(200, _github.status())

    def do_POST(self):
        if not CREATE_LIMIT.allow(self._client()):
            return self._json(429, {"ok": False, "code": "rate_limited", "error": "At most 3 issues per 10 minutes. No issue was opened."})
        n = int(self.headers.get("content-length") or 0)
        self._json(*_github.create(self.rfile.read(n) if 0 < n <= 40000 else b"", self.headers.get("x-action-phrase") or ""))
