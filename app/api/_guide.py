"""
"Check against project guide" (SYNTHETIC DATA app).
The browser sends the selected hole record; this server code forwards it to the n8n AI Agent workflow,
which reads the guide file with its read tool, applies the named rules and answers in JSON.
The webhook URL and secret are server-side environment variables:
  N8N_GUIDE_WEBHOOK_URL   production URL of the agent workflow's Webhook node
  N8N_WEBHOOK_SECRET      same Header Auth secret as the greeting workflow (header N8N_SECRET_HEADER, default X-Webhook-Secret)
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request

from _core import USER_AGENT, _fail

ALLOWED_FIELDS = {
    "record_type", "hole_id", "course", "course_target_tier", "par", "length_yd", "period_from", "period_to",
    "difficulty_index", "hole_tier", "tier_gap", "status", "scores_total", "scores_by_level", "avg_over_par_by_level",
    "green_slope_pct", "elevation_change_ft", "bunker_count", "bunker_area_sqm", "lake_coverage_pct",
    "river_length_m", "dogleg_angle_deg", "fairway_width_yd", "last_renovated_year",
}
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
HOLE_RE = re.compile(r"^[EMH][0-9]{2}$")


def _parse_agent_output(text: str) -> dict | None:
    """The agent is asked for JSON only; tolerate code fences or a sentence around it."""
    s = (text or "").strip()
    if s.startswith("```"):
        s = s.strip("`")
        s = s[s.find("\n") + 1:] if "\n" in s else s
    start, end = s.find("{"), s.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(s[start:end + 1])
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def guide_check(raw: bytes) -> tuple[int, dict]:
    try:
        req_json = json.loads(raw or b"{}")
    except ValueError:
        req_json = {}
    sel = req_json.get("selection") if isinstance(req_json, dict) else None
    if not isinstance(sel, dict) or not sel.get("hole_id"):
        return 400, _fail("missing_selection", "Open a hole first: the check needs a selected hole record.")
    selection = {k: v for k, v in sel.items() if k in ALLOWED_FIELDS}   # only the known record fields leave the app
    # AG3: one id per check (made by the page, reused on a retry) so n8n's save can't write the same check twice
    request_id = str(req_json.get("request_id") or "").strip().lower()
    if not UUID_RE.match(request_id):
        return 400, _fail("bad_request_id", "The check needs a request id (a UUID). Reload the page and try again.")

    url = os.environ.get("N8N_GUIDE_WEBHOOK_URL", "").strip()
    secret = os.environ.get("N8N_WEBHOOK_SECRET", "").strip()
    header = os.environ.get("N8N_SECRET_HEADER", "").strip() or "X-Webhook-Secret"
    timeout = float(os.environ.get("N8N_GUIDE_TIMEOUT_SECONDS", "") or 50)
    missing = [k for k, v in (("N8N_GUIDE_WEBHOOK_URL", url), ("N8N_WEBHOOK_SECRET", secret)) if not v]
    if missing:
        return 500, _fail("not_configured", "The project-guide check isn't configured on the server.",
                          f"Set {' and '.join(missing)} (Vercel > Settings > Environment Variables, or golf-remodel/app/.env "
                          "locally), then redeploy or restart.")
    if not (url.startswith("https://") or url.startswith(("http://localhost", "http://127.0.0.1"))):
        return 500, _fail("bad_url", "N8N_GUIDE_WEBHOOK_URL must be an https:// address.",
                          "Copy the Production URL from the agent workflow's Webhook node.")

    req = urllib.request.Request(url, data=json.dumps({"selection": selection, "request_id": request_id}).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Accept": "application/json",
                                          "User-Agent": USER_AGENT, header: secret})
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            status, body = r.status, r.read(50_000)
    except urllib.error.HTTPError as e:
        status, body = e.code, e.read(50_000)
    except (TimeoutError, OSError) as e:
        reason = getattr(e, "reason", e)
        if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower():
            return 504, _fail("timeout", f"The agent didn't answer within {timeout:g} seconds.",
                              "Open the workflow's Executions in n8n to see whether the agent or the read tool is slow.")
        return 502, _fail("unreachable", "Could not reach the n8n server.", "Check N8N_GUIDE_WEBHOOK_URL and that n8n is running.")
    latency_ms = round((time.time() - started) * 1000)

    try:
        data = json.loads(body)
    except ValueError:
        data = None
    if status in (401, 403):
        return 502, _fail("auth_failed", f"n8n rejected the secret (HTTP {status}).",
                          "The agent workflow's Webhook must use the same Header Auth credential as the greeting workflow.")
    if status == 404:
        return 502, _fail("not_found", "n8n has no active webhook at this URL (HTTP 404).",
                          "Publish the agent workflow and copy its Production URL (n8n may give it a random path).")
    wf_error = data.get("error") if isinstance(data, dict) else None
    if status >= 400 or (isinstance(data, dict) and data.get("ok") is False):
        return 502, _fail("workflow_error", f"The agent workflow returned an error (HTTP {status})"
                          + (f": {str(wf_error)[:300]}" if wf_error else "."), "Open the execution in n8n to see which node failed.")

    # Block 3 workflow: the agent's status is validated, routed by a Switch node and saved in Supabase by n8n.
    # n8n answers only after the insert is confirmed, with the saved row's id; the page then reads that row separately.
    saved_id = str(data.get("id") or "").lower() if isinstance(data, dict) else ""
    if not saved_id and isinstance(data, dict) and "output" in data:      # old (Block 2) workflow still published: show, don't save
        parsed = _parse_agent_output(data["output"]) if isinstance(data["output"], str) else None
        if parsed and isinstance(parsed.get("results"), list):
            return 200, {"ok": True, "legacy": True, "guide_version": str(parsed.get("guide_version") or "")[:60],
                         "results": [{"rule_id": str(r.get("rule_id", "?"))[:20], "result": str(r.get("result", ""))[:200],
                                      "evidence": str(r.get("evidence", ""))[:600]} for r in parsed["results"] if isinstance(r, dict)][:10],
                         "latency_ms": latency_ms, "hole_id": selection.get("hole_id")}
    if not UUID_RE.match(saved_id):
        return 502, _fail("bad_response", "The workflow answered without a saved result id.",
                          "Check the 'Save result' node in the n8n execution: it must return the id from golf_save_guide_result.")
    return 200, {"ok": True, "saved_id": saved_id, "status": data.get("status"), "branch": data.get("branch"),
                 "duplicate": data.get("duplicate") is True, "request_id": request_id, "latency_ms": latency_ms, "hole_id": selection.get("hole_id")}


def read_results(query: dict) -> tuple[int, dict]:
    """Separate read of saved results from Supabase (public read-only RPCs, publishable key)."""
    import _ask
    rid, hole = (query.get("id") or [""])[0].lower(), (query.get("hole") or [""])[0].upper()
    try:
        if rid:
            if not UUID_RE.match(rid):
                return 400, _fail("bad_id", "That isn't a valid result id.")
            row = _ask._rpc("golf_guide_result", {"p_id": rid})
            if not row:
                return 404, _fail("not_found", "No saved result with that id.")
            return 200, {"ok": True, "result": row}
        if not HOLE_RE.match(hole):
            return 400, _fail("bad_hole", "Give ?id=<result id> or ?hole=<hole id>.")
        return 200, {"ok": True, "results": _ask._rpc("golf_guide_results", {"p_hole": hole, "p_limit": 5}) or []}
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return 502, _fail("db_error", "Couldn't read the saved results from the database.")
