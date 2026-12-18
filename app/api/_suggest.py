"""AI suggestions: a rule spots something that needs attention, Claude proposes ONE of the app's four actions with a draft,
and the action runs only when a person approves it with the access phrase. Every decision is logged in Supabase
(golf.ai_suggestion_log: who, when, which action, result). Keys stay on the server.

Rule (checked on every dashboard load): for each course, compare the Difficulty Index of the latest 3 months
(Aug-Oct 2026) with the full season. Needs attention if the latest 3 months are outside the course's target band AND
further from the band than the full season by more than THRESHOLD strokes over par per hole.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import time
import urllib.error
import urllib.request
import uuid

import _ask
import _github
import _mail
import _rules
import _trello

SEASON = ("2025-11-01", "2026-10-31")
LATEST = ("2026-08-01", "2026-10-31")
THRESHOLD = 0.03
RULE = (f"Course Difficulty Index, latest 3 months ({LATEST[0]}..{LATEST[1]}) vs full season: needs attention if the latest 3 months "
        f"are outside the target band and more than {THRESHOLD} strokes further from the band than the full season.")
ACTIONS = ("email", "numeric_change", "trello_task", "github_issue")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_cache: dict = {}


def _fail(code: str, error: str, hint: str = "") -> dict:
    out = {"ok": False, "code": code, "error": error}
    if hint:
        out["hint"] = hint
    return out


def _gap(v: float, lo: float, hi: float) -> float:
    return lo - v if v < lo else (v - hi if v >= hi else 0.0)


def check_rule(threshold: float) -> tuple[list[dict], dict | None]:
    season, latest = (_ask._rpc("golf_overview", {"p_from": a, "p_to": b}) for a, b in (SEASON, LATEST))
    by = {c["course_id"]: c for c in latest.get("courses") or []}
    rows, hits = [], []
    for s in season.get("courses") or []:
        l = by.get(s["course_id"]) or {}
        row = {"course_id": s["course_id"], "course": s["course_name"], "target": s["target_tier"],
               "band": [s["target_min"], s["target_max"]], "season_index": s.get("course_difficulty"),
               "latest_index": l.get("course_difficulty"), "triggered": False}
        if row["season_index"] is None or row["latest_index"] is None:
            row["note"] = "not rated in one of the periods (fewer than 30 scores per skill level), so not checked"
        else:
            gs, gl = _gap(row["season_index"], *row["band"]), _gap(row["latest_index"], *row["band"])
            row.update(season_gap=round(gs, 3), latest_gap=round(gl, 3), drift=round(gl - gs, 3),
                       change_pct=round(100 * (row["latest_index"] - row["season_index"]) / row["season_index"], 1),
                       triggered=gl > 0 and gl - gs > threshold, holes_to_change=l.get("holes_to_change") or [],
                       changes_needed=l.get("changes_needed"), season_holes_to_change=s.get("holes_to_change") or [])
            if row["triggered"]:
                hits.append(row)
        rows.append(row)
    hit = max(hits, key=lambda r: r["drift"]) if hits else None
    return rows, hit


def _finding(hit: dict) -> dict:
    lo, hi = hit["band"]
    band = f"{lo} and above" if hi > 50 else f"{lo}-{hi}"
    fp = f"{hit['course_id']}|{LATEST[0]}|{hit['latest_index']:.3f}|{hit['season_index']:.3f}"
    return {"course_id": hit["course_id"], "course": hit["course"], "target": hit["target"], "band": band,
            "season_period": f"{SEASON[0]}..{SEASON[1]}", "latest_period": f"{LATEST[0]}..{LATEST[1]}",
            "season_index": hit["season_index"], "latest_index": hit["latest_index"], "change_pct": hit["change_pct"],
            "season_gap": hit["season_gap"], "latest_gap": hit["latest_gap"], "drift": hit["drift"],
            "holes_to_change": hit["holes_to_change"], "changes_needed": hit["changes_needed"], "fingerprint": fp,
            "link": f"https://pinecrest-remodel-planner.vercel.app/#/course/{hit['course_id']}?from={LATEST[0]}&to={LATEST[1]}"}


PROMPT = """You help the general manager of Pinecrest Golf Park (ALL DATA IS SYNTHETIC) decide on ONE follow-up action.
A monitoring rule fired. Choose exactly one action from the list and write a short draft. A person will review it; nothing runs
without their approval.

RULE: {rule}
WHAT HAPPENED (use only these numbers, keep units: strokes over par per hole):
{finding}

CURRENT COURSE RULE for this course: at most {limit} off-tier holes (revision {rev}).

ACTIONS YOU CAN CHOOSE FROM:
- "email": send one summary email to the manager. Draft fields: subject (one line), body (plain text, <= 1200 chars).
- "numeric_change": change this course's allowed number of off-tier holes (whole number 0-8). Only choose it if changing that
  limit would actually address what happened; note it changes the fit rule, not how the course plays. Draft fields:
  new_value (integer), reason (15-400 chars).
- "trello_task": create one task card for the course team. Draft fields: title (one line, <= 150 chars), description
  (Markdown, <= 1500 chars: what happened, requested next step, useful response).
- "github_issue": open one technical issue (only for a suspected calculation/data problem, not for a course that plays off
  target). Draft fields: title (<= 150 chars), body (Markdown, <= 2000 chars: observed, expected, evidence, requested investigation).

Write any possible reason as a hypothesis, never as fact. Include the two periods and the numbers. Mention SYNTHETIC DATA.
Reply with ONLY a JSON object, no other text: {{"action": "...", "why": "one sentence on why this action fits", "draft": {{...}}}}"""


def _ai(finding: dict, rule_now: dict) -> dict:
    import anthropic
    client = anthropic.Anthropic()
    text = PROMPT.format(rule=RULE, finding=json.dumps({k: v for k, v in finding.items() if k not in ("fingerprint",)}, indent=1),
                         limit=rule_now.get("max_off_tier_holes"), rev=rule_now.get("rules_revision"))
    msg = client.beta.messages.create(model=_ask.MODEL, max_tokens=2000, betas=["server-side-fallback-2026-07-01"],
                                      fallbacks="default", output_config={"effort": "low"},
                                      messages=[{"role": "user", "content": text}])
    out = "".join(getattr(b, "text", "") for b in msg.content)
    m = re.search(r"\{.*\}", out, re.S)
    data = json.loads(m.group(0)) if m else None
    return _validate(data)


def _validate(p: object) -> dict:
    if not isinstance(p, dict) or p.get("action") not in ACTIONS or not isinstance(p.get("draft"), dict):
        raise ValueError("bad proposal")
    d, a = p["draft"], p["action"]
    s = lambda k, n: str(d.get(k) or "").strip()[:n]
    if a == "email":
        draft = {"subject": s("subject", 150).replace("\n", " "), "body": s("body", 1500)}
    elif a == "trello_task":
        draft = {"title": s("title", 150).replace("\n", " "), "description": s("description", 2000)}
    elif a == "github_issue":
        draft = {"title": s("title", 150).replace("\n", " "), "body": s("body", 3000)}
    else:
        draft = {"new_value": int(d.get("new_value")), "reason": s("reason", 400)}
        if not 0 <= draft["new_value"] <= 8:
            raise ValueError("bad value")
    if not all(v != "" for v in draft.values()):
        raise ValueError("empty draft")
    return {"action": a, "why": str(p.get("why") or "").strip()[:300], "draft": draft}


def suggest(threshold: float = THRESHOLD, fresh: bool = False) -> dict:
    try:
        rows, hit = check_rule(threshold)
        recent = _ask._rpc("golf_ai_decisions", {"p_limit": 5}) or []
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, KeyError, TypeError):
        return _fail("db_error", "Couldn't read the KPIs to check the rule. Try again in a moment.")
    out = {"ok": True, "rule": RULE, "threshold": threshold, "checked": rows, "recent": recent, "triggered": bool(hit)}
    if not hit:
        return out
    finding = _finding(hit)
    out["finding"] = finding
    done = next((r for r in recent if r.get("fingerprint") == finding["fingerprint"]), None)
    if done and not fresh:
        out["handled"] = done                     # already approved/rejected for these same numbers: don't propose again
        return out
    if not os.environ.get("ANTHROPIC_API_KEY", "").strip():
        out["proposal_error"] = "The AI isn't configured on the server (ANTHROPIC_API_KEY)."
        return out
    key = (finding["fingerprint"], fresh and time.time() // 1)
    cached = _cache.get(key)
    if cached and time.time() - cached["at"] < 1800 and not fresh:
        out["proposal"] = cached["proposal"]
        return out
    try:
        rule_now = _ask._rpc("golf_course_rules", {"p_course": finding["course_id"]}) or {}
        prop = _ai(finding, rule_now)
    except Exception:  # noqa: BLE001
        out["proposal_error"] = "The AI didn't return a usable proposal. Reload to try again; nothing was run."
        return out
    prop.update(proposal_id=str(uuid.uuid4()), model=_ask.MODEL, created_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                expected_value=rule_now.get("max_off_tier_holes"), expected_revision=rule_now.get("rules_revision"))
    _cache[key] = {"at": time.time(), "proposal": prop}
    out["proposal"] = prop
    return out


def _log(cfg: dict, args: dict) -> tuple[int, object]:
    return _rules._rpc("golf_log_ai_decision", args, cfg["key"], cfg["url"])


def decide(raw: bytes, phrase: str) -> tuple[int, dict]:
    try:
        req = json.loads(raw or b"{}")
    except ValueError:
        req = None
    if not isinstance(req, dict):
        return 400, _fail("bad_request", "Send JSON with proposal_id, decision, decided_by, action, draft and finding.")
    pid = str(req.get("proposal_id") or "").lower()
    decision = req.get("decision")
    who = str(req.get("decided_by") or "").strip()
    finding = req.get("finding") if isinstance(req.get("finding"), dict) else None
    if not UUID_RE.match(pid) or decision not in ("approved", "rejected") or not finding:
        return 400, _fail("bad_request", "Missing proposal, decision or finding. Reload the page.")
    if not 2 <= len(who) <= 60:
        return 400, _fail("bad_name", "Type your name (2-60 characters) so the decision is recorded.")
    try:
        prop = _validate({"action": req.get("action"), "draft": req.get("draft"), "why": req.get("why")})
    except (ValueError, TypeError):
        return 400, _fail("bad_draft", "The draft is incomplete or invalid. Nothing was run.")
    cfg = _rules.config()
    if not cfg["key"] or not cfg["phrase"]:
        return 503, _fail("not_configured", "Decisions can't be recorded: SUPABASE_SECRET_KEY or ACTION_PASSPHRASE is missing.")
    if not phrase or not hmac.compare_digest(phrase.encode(), cfg["phrase"].encode()):
        return 403, _fail("bad_phrase", "The access phrase is wrong. Nothing was run or recorded.")

    result = None
    if decision == "approved":
        a, d = prop["action"], prop["draft"]
        if a == "email":
            body = json.dumps({"subject": d["subject"], "body": d["body"], "request_id": pid,
                               "context": {"source": "AI suggestion", "course": finding.get("course")}}).encode()
            st, res = _mail.send(body, phrase)
        elif a == "trello_task":
            st, res = _trello.create(json.dumps({"title": d["title"], "description": d["description"], "request_id": pid}).encode(), phrase)
        elif a == "github_issue":
            st, res = _github.create(json.dumps({"title": d["title"], "body": d["body"], "request_id": pid}).encode(), phrase)
        else:
            st, res = _rules.save(json.dumps({"course": finding.get("course_id"), "new_value": d["new_value"],
                                              "expected_value": req.get("expected_value"), "expected_revision": req.get("expected_revision"),
                                              "reason": d["reason"], "request_id": pid, "changed_by": who,
                                              "source_context": f"AI suggestion {pid[:8]} approved by {who}"}).encode(), phrase)
        if st != 200 or not res.get("ok"):
            res = res if isinstance(res, dict) else {}
            return st if st >= 400 else 502, {**_fail(res.get("code", "action_failed"), (res.get("error") or "The action failed.") +
                                                      " Nothing was recorded as approved.", res.get("hint", "")), "action_status": st}
        result = {k: res.get(k) for k in ("id", "url", "number", "status", "request_id", "change_id", "rules_revision", "new_value", "to_masked") if res.get(k) is not None}
    try:
        st, logged = _log(cfg, {"p_proposal_id": pid, "p_rule": RULE, "p_finding": finding, "p_action": prop["action"],
                                "p_draft": prop["draft"], "p_decision": decision, "p_decided_by": who, "p_result": result,
                                "p_model": str(req.get("model") or _ask.MODEL)[:60]})
    except (TimeoutError, OSError):
        st, logged = 0, None
    if st != 200 or not isinstance(logged, dict) or not logged.get("ok"):
        return 502, {"ok": False, "code": "log_failed", "result": result,
                     "error": ("The action ran, but recording the approval failed." if result else "Recording the rejection failed.") +
                              " Press the same button again: it won't run the action twice."}
    return 200, {"ok": True, "decision": decision, "result": result, "log": logged}
