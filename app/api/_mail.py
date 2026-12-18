"""Email a reviewed finding through Resend (server side only).

Environment (Vercel > Settings > Environment Variables, or app/.env locally):
  RESEND_API_KEY     Resend API key (full access lets the app also read delivery status)
  EMAIL_TO           the one permitted recipient (with Resend's test sender: your Resend account's own address)
  EMAIL_FROM         optional, default "Pinecrest Remodel Planner <onboarding@resend.dev>" (Resend's test sender)
  ACTION_PASSPHRASE  access phrase a person must type before the app sends anything (the site is public)

The recipient is fixed on the server, so a visitor can't send mail to arbitrary addresses. Every send carries a
request marker (UUID) that is used as Resend's Idempotency-Key, so retrying an uncertain send never sends twice.
"""
from __future__ import annotations

import hmac
import html
import json
import os
import re
import time
import urllib.error
import urllib.request

RESEND = "https://api.resend.com"
USER_AGENT = "pinecrest-remodel-planner/1.0"
DEFAULT_FROM = "Pinecrest Remodel Planner <onboarding@resend.dev>"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
EMAIL_ID_RE = re.compile(r"^[0-9a-f-]{20,64}$")
MAX_SUBJECT, MAX_BODY = 150, 6000


def config() -> dict:
    return {
        "key": os.environ.get("RESEND_API_KEY", "").strip(),
        "to": os.environ.get("EMAIL_TO", "").strip(),
        "from": os.environ.get("EMAIL_FROM", "").strip() or DEFAULT_FROM,
        "phrase": os.environ.get("ACTION_PASSPHRASE", "").strip(),
    }


def mask(addr: str) -> str:
    """g***o@gmail.com - enough to recognise your own address without publishing it on a public page."""
    name, _, domain = addr.partition("@")
    if not domain:
        return "***"
    return (name[0] + "***" + (name[-1] if len(name) > 2 else "") + "@" + domain) if name else "***@" + domain


def _fail(code: str, error: str, hint: str = "") -> dict:
    out = {"ok": False, "code": code, "error": error}
    if hint:
        out["hint"] = hint
    return out


def missing_settings(cfg: dict) -> list[str]:
    return [k for k, v in (("RESEND_API_KEY", cfg["key"]), ("EMAIL_TO", cfg["to"]), ("ACTION_PASSPHRASE", cfg["phrase"])) if not v]


def status() -> dict:
    """What the compose panel may show: configured or not, masked recipient, sender. Never the key or phrase."""
    cfg = config()
    missing = missing_settings(cfg)
    return {"ok": True, "configured": not missing, "missing": missing,
            "to_masked": mask(cfg["to"]) if cfg["to"] else None, "from": cfg["from"],
            "test_sender": cfg["from"].endswith("@resend.dev>") or cfg["from"].endswith("@resend.dev")}


def _call(method: str, path: str, key: str, payload: dict | None = None, idem: str | None = None) -> tuple[int, dict | None]:
    headers = {"Authorization": f"Bearer {key}", "Accept": "application/json", "User-Agent": USER_AGENT}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode()
    if idem:
        headers["Idempotency-Key"] = idem
    req = urllib.request.Request(RESEND + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            status, body = r.status, r.read(50_000)
    except urllib.error.HTTPError as e:
        status, body = e.code, e.read(50_000)
    try:
        return status, json.loads(body or b"{}")
    except ValueError:
        return status, None


def _provider_error(status: int, data: dict | None) -> tuple[int, dict]:
    msg = str((data or {}).get("message") or "")[:300]
    name = str((data or {}).get("name") or "")
    if status in (401, 403) and ("testing emails" in msg.lower() or "verify a domain" in msg.lower()):
        return 502, _fail("recipient_not_permitted", "Resend refused the recipient: " + msg,
                          "With the test sender (onboarding@resend.dev), EMAIL_TO must be the address you signed up to Resend with.")
    if status in (401, 403):
        return 502, _fail("auth_failed", f"Resend rejected the API key (HTTP {status}). {msg}".strip(),
                          "Create a new key in Resend > API Keys and paste it into RESEND_API_KEY in Vercel, then redeploy.")
    if status == 409:
        return 409, _fail("idempotency_conflict", "This request marker was already used with different content. " + msg,
                          "Reload the panel to get a new request marker, review the message again and send once.")
    if status == 422:
        return 502, _fail("invalid_request", f"Resend refused the message ({name or 'validation_error'}): {msg}",
                          "Check EMAIL_FROM and EMAIL_TO in the server settings.")
    if status == 429:
        return 429, _fail("provider_rate_limited", "Resend's rate limit was reached. Wait a minute before trying again.")
    return 502, _fail("provider_error", f"Resend answered with HTTP {status}. {msg}".strip())


def send(raw: bytes, phrase: str) -> tuple[int, dict]:
    try:
        req = json.loads(raw or b"{}")
    except ValueError:
        req = None
    if not isinstance(req, dict):
        return 400, _fail("bad_request", "Send JSON with subject, body and request_id.")
    subject = str(req.get("subject") or "").strip()
    body = str(req.get("body") or "").replace("\r\n", "\n").strip()
    request_id = str(req.get("request_id") or "").strip().lower()
    context = req.get("context") if isinstance(req.get("context"), dict) else {}
    if not subject or not body:
        return 400, _fail("empty", "Subject and message can't be empty.")
    if len(subject) > MAX_SUBJECT or len(body) > MAX_BODY:
        return 400, _fail("too_long", f"Keep the subject under {MAX_SUBJECT} and the message under {MAX_BODY} characters.")
    if "\n" in subject:
        return 400, _fail("bad_subject", "The subject must be a single line.")
    if not UUID_RE.match(request_id):
        return 400, _fail("bad_request_id", "Missing request marker. Reload the page and try again.")

    cfg = config()
    missing = missing_settings(cfg)
    if missing:
        return 503, _fail("not_configured", "Email isn't configured on the server yet. Nothing was sent.",
                          f"Set {', '.join(missing)} in Vercel > Settings > Environment Variables, then redeploy.")
    if not phrase or not hmac.compare_digest(phrase.encode(), cfg["phrase"].encode()):
        return 403, _fail("bad_phrase", "The access phrase is wrong. Nothing was sent.")

    source = str(context.get("view") or "")[:80]
    payload = {
        "from": cfg["from"], "to": [cfg["to"]], "subject": subject, "text": body,
        "html": ('<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;white-space:pre-wrap">'
                 + html.escape(body) + "</div>"),
        "headers": {"X-Pinecrest-Request": request_id},
        "tags": [{"name": "request_id", "value": request_id}, {"name": "app", "value": "pinecrest"}]
                + ([{"name": "source", "value": re.sub(r"[^A-Za-z0-9_-]", "_", source)[:60]}] if source else []),
    }
    started = time.time()
    try:
        status, data = _call("POST", "/emails", cfg["key"], payload, idem=request_id)
    except (TimeoutError, OSError):
        # the result is unknown: the same request marker makes a retry safe (Resend won't send it twice)
        return 504, _fail("uncertain", "No answer from Resend, so it's unknown whether the email was accepted.",
                          "Check your inbox first. If nothing arrived, press Send again: it reuses the same request marker, "
                          "so Resend will not send a second copy.")
    if status >= 300 or not isinstance(data, dict) or not data.get("id"):
        return _provider_error(status, data)
    return 200, {"ok": True, "id": data["id"], "request_id": request_id, "to_masked": mask(cfg["to"]), "from": cfg["from"],
                 "subject": subject, "accepted_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                 "latency_ms": round((time.time() - started) * 1000)}


def lookup(email_id: str) -> tuple[int, dict]:
    """Fresh read of a sent email from Resend: last event (sent / delivered / bounced ...) and the stored content."""
    email_id = (email_id or "").strip().lower()
    if not EMAIL_ID_RE.match(email_id):
        return 400, _fail("bad_id", "That isn't a Resend message ID.")
    cfg = config()
    if not cfg["key"]:
        return 503, _fail("not_configured", "RESEND_API_KEY isn't set on the server.")
    try:
        status, data = _call("GET", f"/emails/{email_id}", cfg["key"])
    except (TimeoutError, OSError):
        return 504, _fail("timeout", "Resend didn't answer. Try again in a moment.")
    if status in (401, 403) and "restricted" in json.dumps(data or {}).lower():
        return 502, _fail("restricted_key", "The API key can only send, so the app can't read delivery status.",
                          "Check the message in Resend > Emails instead, or use a Full access key.")
    if status == 404:
        return 404, _fail("not_found", "Resend has no email with this ID.")
    if status >= 300 or not isinstance(data, dict):
        return _provider_error(status, data)
    to = data.get("to") or []
    return 200, {"ok": True, "id": data.get("id"), "last_event": data.get("last_event"), "created_at": data.get("created_at"),
                 "subject": data.get("subject"), "from": data.get("from"),
                 "to_masked": [mask(t) for t in (to if isinstance(to, list) else [to])],
                 "text": (data.get("text") or "")[:MAX_BODY]}
