"""Vercel function: GET /api/guide-result?id=<uuid> | ?hole=E04 - reads saved guide results back from Supabase."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402
import _guide  # noqa: E402

LIMIT = _core.RateLimiter(limit=40, window=60)


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if not LIMIT.allow((self.headers.get("x-forwarded-for") or "unknown").split(",")[0].strip()):
            code, out = 429, {"ok": False, "error": "Too many requests."}
        else:
            code, out = _guide.read_results(parse_qs(urlparse(self.path).query))
        body = json.dumps(out, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
