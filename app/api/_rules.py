"""Course rule writeback (server side only): golf.dim_course.max_off_tier_holes through Supabase RPCs.

Environment (Vercel > Settings > Environment Variables, or app/.env locally):
  SUPABASE_SECRET_KEY  Supabase secret key (sb_secret_...) or legacy service_role key. Server only: it is the only
                       key allowed to call public.golf_set_max_off_tier (the publishable key gets "permission denied").
  ACTION_PASSPHRASE    access phrase a person must type before the app writes anything (shared with the email action)
  SUPABASE_URL         optional, defaults to this project's URL
"""
from __future__ import annotations

import hmac
import json
import os
import re
import urllib.error
import urllib.request

DEFAULT_URL = "https://vajyidardmdtdxdgirdn.supabase.co"
USER_AGENT = "pinecrest-remodel-planner/1.0"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
COURSE_RE = re.compile(r"^C[0-9]{1,2}$")


def config() -> dict:
    return {"url": (os.environ.get("SUPABASE_URL", "").strip() or DEFAULT_URL).rstrip("/"),
            "key": os.environ.get("SUPABASE_SECRET_KEY", "").strip(),
            "phrase": os.environ.get("ACTION_PASSPHRASE", "").strip()}


def _fail(code: str, error: str, hint: str = "", **extra) -> dict:
    out = {"ok": False, "code": code, "error": error, **extra}
    if hint:
        out["hint"] = hint
    return out


def _rpc(fn: str, args: dict, key: str, url: str) -> tuple[int, object]:
    headers = {"apikey": key, "Content-Type": "application/json", "Accept": "application/json", "User-Agent": USER_AGENT}
    if key.startswith("eyJ"):                      # legacy JWT keys also need the Authorization header
        headers["Authorization"] = f"Bearer {key}"
    req = urllib.request.Request(f"{url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(), method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            status, body = r.status, r.read(100_000)
    except urllib.error.HTTPError as e:
        status, body = e.code, e.read(100_000)
    try:
        return status, json.loads(body or b"null")
    except ValueError:
        return status, None


def status() -> dict:
    cfg = config()
    missing = [k for k, v in (("SUPABASE_SECRET_KEY", cfg["key"]), ("ACTION_PASSPHRASE", cfg["phrase"])) if not v]
    return {"ok": True, "configured": not missing, "missing": missing}


def read(course: str, public_key: str) -> tuple[int, dict]:
    """Server-side read of the stored value (uses the read-only RPC; the secret key isn't needed for this)."""
    if not COURSE_RE.match(course or ""):
        return 400, _fail("bad_course", "Unknown course id.")
    cfg = config()
    try:
        st, data = _rpc("golf_course_rules", {"p_course": course}, cfg["key"] or public_key, cfg["url"])
    except (TimeoutError, OSError):
        return 504, _fail("timeout", "The database didn't answer. Try again in a moment.")
    if st != 200:
        return 502, _fail("db_error", f"The database answered with HTTP {st}.")
    if not data:
        return 404, _fail("not_found", f"Course {course} not found.")
    return 200, {"ok": True, **status(), "rule": data}


def save(raw: bytes, phrase: str) -> tuple[int, dict]:
    try:
        req = json.loads(raw or b"{}")
    except ValueError:
        req = None
    if not isinstance(req, dict):
        return 400, _fail("bad_request", "Send JSON with course, new_value, expected_value, expected_revision, reason, changed_by, request_id.")
    course = str(req.get("course") or "")
    request_id = str(req.get("request_id") or "").lower()
    reason = str(req.get("reason") or "").strip()
    changed_by = str(req.get("changed_by") or "").strip()
    try:
        new, old, rev = int(req["new_value"]), int(req["expected_value"]), int(req["expected_revision"])
    except (KeyError, TypeError, ValueError):
        return 400, _fail("bad_number", "New value, expected value and revision must be whole numbers.")
    if not COURSE_RE.match(course) or not UUID_RE.match(request_id):
        return 400, _fail("bad_request", "Missing course or request marker. Reload the page and try again.")
    if not 2 <= len(changed_by) <= 60:
        return 400, _fail("bad_name", "Type your name (2-60 characters): every change records who made it. Nothing was saved.")

    cfg = config()
    missing = status()["missing"]
    if missing:
        return 503, _fail("not_configured", "Saving isn't configured on the server yet. Nothing was saved.",
                          f"Set {', '.join(missing)} in Vercel > Settings > Environment Variables, then redeploy.")
    if not phrase or not hmac.compare_digest(phrase.encode(), cfg["phrase"].encode()):
        return 403, _fail("bad_phrase", "The access phrase is wrong. Nothing was saved.")

    args = {"p_course": course, "p_new": new, "p_expected_old": old, "p_expected_revision": rev, "p_reason": reason,
            "p_request_id": request_id, "p_changed_by": changed_by, "p_source_context": str(req.get("source_context") or "")[:200]}
    try:
        st, data = _rpc("golf_set_max_off_tier", args, cfg["key"], cfg["url"])
    except (TimeoutError, OSError):
        return 504, _fail("uncertain", "No answer from the database, so it's unknown whether the change was saved.",
                          "Reload the value first. If it didn't change, save again: the same request marker can't write twice.")
    if st in (401, 403):
        return 502, _fail("auth_failed", f"Supabase refused the server key (HTTP {st}).",
                          "SUPABASE_SECRET_KEY must be the project's secret key (Supabase > Project Settings > API Keys).")
    if st != 200 or not isinstance(data, dict):
        return 502, _fail("db_error", f"The database answered with HTTP {st}.")
    if data.get("status") == "conflict":
        return 409, _fail("conflict", data.get("error", "Conflict."), "Reload the current value, reconsider the change, then save again.",
                          current_value=data.get("current_value"), current_revision=data.get("current_revision"))
    if not data.get("ok"):
        return 400, _fail("invalid", data.get("error", "The database rejected the value."))
    return 200, data
