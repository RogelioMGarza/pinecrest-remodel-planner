"""Vercel function /api/trello-card
  GET              -> is Trello configured? destination board/list names, token scope and expiry (never the key or token)
  GET ?id=<card>   -> fresh read of a created card (name, description, list, members, due)
  POST             -> create one reviewed card in the permitted list; needs the X-Action-Phrase header (ACTION_PASSPHRASE)"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402
import _trello  # noqa: E402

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
        if q.get("id"):
            return self._json(*_trello.lookup(q["id"][0]))
        return self._json(200, _trello.status())

    def do_POST(self):
        if not CREATE_LIMIT.allow(self._client()):
            return self._json(429, {"ok": False, "code": "rate_limited", "error": "At most 3 cards per 10 minutes. No card was created."})
        n = int(self.headers.get("content-length") or 0)
        self._json(*_trello.create(self.rfile.read(n) if 0 < n <= 20000 else b"", self.headers.get("x-action-phrase") or ""))
