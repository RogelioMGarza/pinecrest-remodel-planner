"""Vercel function /api/suggest
  GET  [?threshold=0.03][&fresh=1] -> check the rule; if it fires, Claude proposes one action with a draft (nothing runs)
  POST {proposal_id, decision, decided_by, action, draft, finding, ...} + X-Action-Phrase
       -> approved: run the existing action, then log who/when; rejected: log only, nothing runs"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402
import _suggest  # noqa: E402

READ_LIMIT = _core.RateLimiter(limit=20, window=60)
FRESH_LIMIT = _core.RateLimiter(limit=4, window=600)
DECIDE_LIMIT = _core.RateLimiter(limit=6, window=600)


class handler(BaseHTTPRequestHandler):
    def _json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _client(self) -> str:
        return (self.headers.get("x-forwarded-for") or "unknown").split(",")[0].strip()

    def do_GET(self):
        q = parse_qs(urlparse(self.path).query)
        fresh = (q.get("fresh") or ["0"])[0] == "1"
        if not READ_LIMIT.allow(self._client()) or (fresh and not FRESH_LIMIT.allow(self._client())):
            return self._json(429, {"ok": False, "error": "Too many requests. Wait a few minutes."})
        try:
            t = min(max(float((q.get("threshold") or [_suggest.THRESHOLD])[0]), 0.0), 1.0)
        except ValueError:
            t = _suggest.THRESHOLD
        self._json(200, _suggest.suggest(t, fresh))

    def do_POST(self):
        if not DECIDE_LIMIT.allow(self._client()):
            return self._json(429, {"ok": False, "error": "At most 6 decisions per 10 minutes."})
        n = int(self.headers.get("content-length") or 0)
        self._json(*_suggest.decide(self.rfile.read(n) if 0 < n <= 40000 else b"", self.headers.get("x-action-phrase") or ""))
