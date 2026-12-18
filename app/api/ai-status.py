"""Vercel function: GET /api/ai-status - tells the page whether AI explanations are available."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _core  # noqa: E402


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        s = _core.status()
        if s["provider"] == "ollama":          # a local model can't be reached from the cloud
            s = {"available": False}
        body = json.dumps(s).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
