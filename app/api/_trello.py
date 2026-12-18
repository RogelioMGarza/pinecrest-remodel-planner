"""Turn a reviewed finding into a Trello card (server side only).

Environment (Vercel > Settings > Environment Variables, or app/.env locally):
  TRELLO_API_KEY     API key of your Trello Power-Up (trello.com/power-ups/admin > your Power-Up > API key)
  TRELLO_TOKEN       token you authorized for that key (scope read,write; set an expiry, e.g. 30 days)
  TRELLO_LIST_ID     the one permitted destination list (24-character id); cards can only go there
  ACTION_PASSPHRASE  access phrase a person must type before the app creates anything (shared with the other actions)

Key and token are sent in the Authorization header, never in a URL, and are never returned to the page. Trello has no
idempotency key, so every card description carries a request marker; before creating, the server looks for that
marker in the destination list and returns the existing card instead of making a duplicate.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.trello.com/1"
USER_AGENT = "pinecrest-remodel-planner/1.0"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
ID_RE = re.compile(r"^[0-9a-f]{24}$")
MAX_TITLE, MAX_DESC = 200, 6000
MARKER = "Request marker: "


def config() -> dict:
    return {"key": os.environ.get("TRELLO_API_KEY", "").strip(),
            "token": os.environ.get("TRELLO_TOKEN", "").strip(),
            "list": os.environ.get("TRELLO_LIST_ID", "").strip(),
            "phrase": os.environ.get("ACTION_PASSPHRASE", "").strip()}


def _fail(code: str, error: str, hint: str = "", **extra) -> dict:
    out = {"ok": False, "code": code, "error": error, **extra}
    if hint:
        out["hint"] = hint
    return out


def missing_settings(cfg: dict) -> list[str]:
    return [k for k, v in (("TRELLO_API_KEY", cfg["key"]), ("TRELLO_TOKEN", cfg["token"]),
                           ("TRELLO_LIST_ID", cfg["list"]), ("ACTION_PASSPHRASE", cfg["phrase"])) if not v]


def _call(method: str, path: str, cfg: dict, params: dict | None = None, body: dict | None = None) -> tuple[int, object]:
    url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
    headers = {"Authorization": f'OAuth oauth_consumer_key="{cfg["key"]}", oauth_token="{cfg["token"]}"',
               "Accept": "application/json", "User-Agent": USER_AGENT}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            status, raw = r.status, r.read(400_000)
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read(20_000)
    try:
        return status, json.loads(raw or b"null")
    except ValueError:
        return status, {"message": raw[:200].decode("utf-8", "replace")}


def _auth_error(st: int) -> dict:
    return _fail("auth_failed", f"Trello refused the key or token (HTTP {st}).",
                 "Check TRELLO_API_KEY and TRELLO_TOKEN in Vercel. The token may have expired or been revoked: authorize a new one, then redeploy.")


def status() -> dict:
    """Connection check for the panel: destination list and board names, token scope and expiry. Never the key or token."""
    cfg = config()
    missing = missing_settings(cfg)
    out = {"ok": True, "configured": not missing, "missing": missing}
    if cfg["key"] and cfg["token"] and not cfg["list"]:
        # Help pick the destination: open boards and lists the token can see (ids are not secrets; key/token stay here).
        try:
            st, boards = _call("GET", "/members/me/boards", cfg, {"filter": "open", "fields": "name", "lists": "open", "list_fields": "name"})
        except (TimeoutError, OSError):
            st, boards = 0, None
        if st in (401, 403):
            out["problem"] = _auth_error(st)["error"]
        elif st == 200 and isinstance(boards, list):
            out["choose_list"] = [{"board": b.get("name"), "lists": [{"name": l.get("name"), "id": l.get("id")} for l in b.get("lists") or []]}
                                  for b in boards]
        return out
    if not (cfg["key"] and cfg["token"] and cfg["list"]):
        return out
    if not ID_RE.match(cfg["list"]):
        out.update(configured=False, problem="TRELLO_LIST_ID doesn't look like a Trello list id (24 hex characters).")
        return out
    try:
        st, lst = _call("GET", f"/lists/{cfg['list']}", cfg, {"fields": "name,closed,idBoard"})
        if st in (401, 403):
            out.update(configured=False, problem=_auth_error(st)["error"]); return out
        if st != 200 or not isinstance(lst, dict):
            out.update(configured=False, problem=f"Trello couldn't find the list in TRELLO_LIST_ID (HTTP {st})."); return out
        _, board = _call("GET", f"/boards/{lst['idBoard']}", cfg, {"fields": "name,closed,url"})
        _, tok = _call("GET", f"/tokens/{cfg['token']}", cfg, {"fields": "dateCreated,dateExpires,permissions"})
    except (TimeoutError, OSError):
        out.update(configured=False, problem="Trello didn't answer. Try again in a moment."); return out
    perms = (tok or {}).get("permissions") or []
    out.update(destination={"list": lst.get("name"), "list_closed": lst.get("closed"), "list_id_tail": cfg["list"][-6:],
                            "board": (board or {}).get("name"), "board_closed": (board or {}).get("closed"),
                            "board_url": (board or {}).get("url")},
               token={"created": (tok or {}).get("dateCreated"), "expires": (tok or {}).get("dateExpires"),
                      "scopes": sorted({("read" if p.get("read") else "") + ("+write" if p.get("write") else "") for p in perms} - {""}),
                      "applies_to": sorted({p.get("modelType") for p in perms if p.get("modelType")})})
    if lst.get("closed") or (board or {}).get("closed"):
        out.update(configured=False, problem="The destination list or its board is archived.")
    return out


def _find_existing(cfg: dict, request_id: str) -> dict | None:
    st, cards = _call("GET", f"/lists/{cfg['list']}/cards", cfg, {"fields": "name,desc,shortUrl,url,dateLastActivity"})
    if st == 200 and isinstance(cards, list):
        for c in cards:
            if MARKER + request_id in (c.get("desc") or ""):
                return c
    return None


def create(raw: bytes, phrase: str) -> tuple[int, dict]:
    try:
        req = json.loads(raw or b"{}")
    except ValueError:
        req = None
    if not isinstance(req, dict):
        return 400, _fail("bad_request", "Send JSON with title, description and request_id.")
    title = str(req.get("title") or "").strip()
    desc = str(req.get("description") or "").strip()
    request_id = str(req.get("request_id") or "").lower()
    if not title or len(title) > MAX_TITLE or "\n" in title:
        return 400, _fail("bad_title", f"The title must be one line of 1–{MAX_TITLE} characters.")
    if not desc or len(desc) > MAX_DESC:
        return 400, _fail("bad_description", f"The description must be 1–{MAX_DESC} characters.")
    if not UUID_RE.match(request_id):
        return 400, _fail("bad_request", "Missing request marker. Reload the page and try again.")

    cfg = config()
    missing = missing_settings(cfg)
    if missing:
        return 503, _fail("not_configured", "Trello isn't configured on the server yet. No card was created.",
                          f"Set {', '.join(missing)} in Vercel > Settings > Environment Variables, then redeploy.")
    if not phrase or not hmac.compare_digest(phrase.encode(), cfg["phrase"].encode()):
        return 403, _fail("bad_phrase", "The access phrase is wrong. No card was created.")

    full_desc = f"{desc}\n\n---\n{MARKER}{request_id}"
    try:
        existing = _find_existing(cfg, request_id)
        if existing:
            return 200, {"ok": True, "status": "already_created", "id": existing["id"], "url": existing.get("shortUrl") or existing.get("url"),
                         "name": existing.get("name"), "request_id": request_id}
        st, card = _call("POST", "/cards", cfg, body={"idList": cfg["list"], "name": title, "desc": full_desc, "pos": "top"})
    except (TimeoutError, OSError):
        return 504, _fail("uncertain", "No answer from Trello, so it's unknown whether the card was created.",
                          "Open the list in Trello first. Pressing Create again with the same text is safe: the server finds the marker and won't duplicate it.")
    if st in (401, 403):
        return 502, _auth_error(st)
    if st == 429:
        return 503, _fail("provider_rate_limited", "Trello is rate limiting requests. Wait a minute. No card was created.")
    if st != 200 or not isinstance(card, dict) or not card.get("id"):
        msg = card.get("message") if isinstance(card, dict) else None
        return 502, _fail("trello_error", f"Trello answered with HTTP {st}{': ' + str(msg) if msg else ''}. No card is known to be created.")
    return 200, {"ok": True, "status": "created", "id": card["id"], "url": card.get("shortUrl") or card.get("url"),
                 "name": card.get("name"), "request_id": request_id, "created_list": cfg["list"][-6:]}


def lookup(card_id: str) -> tuple[int, dict]:
    """Fresh read of a card: where it is and what it says, plus members/due so the page can say what is not yet known."""
    if not ID_RE.match(card_id or ""):
        return 400, _fail("bad_id", "That isn't a Trello card id.")
    cfg = config()
    if not (cfg["key"] and cfg["token"]):
        return 503, _fail("not_configured", "Trello isn't configured on the server yet.")
    try:
        st, c = _call("GET", f"/cards/{card_id}", cfg, {"fields": "name,desc,idList,idBoard,shortUrl,closed,idMembers,due,dueComplete,dateLastActivity",
                                                       "list": "true", "board": "true", "list_fields": "name", "board_fields": "name"})
    except (TimeoutError, OSError):
        return 504, _fail("timeout", "Trello didn't answer. Try again in a moment.")
    if st in (401, 403):
        return 502, _auth_error(st)
    if st == 404:
        return 404, _fail("not_found", "Trello has no card with that id (it may have been deleted).")
    if st != 200 or not isinstance(c, dict):
        return 502, _fail("trello_error", f"Trello answered with HTTP {st}.")
    return 200, {"ok": True, "id": c.get("id"), "name": c.get("name"), "desc": c.get("desc"), "url": c.get("shortUrl"),
                 "list": (c.get("list") or {}).get("name"), "board": (c.get("board") or {}).get("name"),
                 "in_permitted_list": c.get("idList") == cfg["list"], "archived": c.get("closed"),
                 "members": len(c.get("idMembers") or []), "due": c.get("due"), "due_complete": c.get("dueComplete"),
                 "last_activity": c.get("dateLastActivity")}
