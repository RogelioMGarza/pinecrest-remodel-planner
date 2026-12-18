"""Open a reviewed technical-investigation issue on GitHub (server side only).

Environment (Vercel > Settings > Environment Variables, or app/.env locally):
  GITHUB_TOKEN       fine-grained personal access token, "Only select repositories" = the one repo below,
                     Repository permissions > Issues: Read and write (Metadata: Read is added automatically). Set an expiry.
  GITHUB_REPO        the one permitted repository, as owner/name; issues can only go there
  ACTION_PASSPHRASE  access phrase a person must type before the app creates anything (shared with the other actions)

The token is sent in the Authorization header and is never returned to the page. GitHub has no idempotency key for
issues, so every issue body carries a request marker; before creating, the server looks for that marker among the
repository's recent issues and returns the existing issue instead of opening a duplicate.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.github.com"
USER_AGENT = "pinecrest-remodel-planner/1.0"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
REPO_RE = re.compile(r"^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$")
MAX_TITLE, MAX_BODY = 200, 20000
MARKER = "Request marker: "


def config() -> dict:
    return {"token": os.environ.get("GITHUB_TOKEN", "").strip(),
            "repo": os.environ.get("GITHUB_REPO", "").strip(),
            "phrase": os.environ.get("ACTION_PASSPHRASE", "").strip()}


def _fail(code: str, error: str, hint: str = "", **extra) -> dict:
    out = {"ok": False, "code": code, "error": error, **extra}
    if hint:
        out["hint"] = hint
    return out


def missing_settings(cfg: dict) -> list[str]:
    return [k for k, v in (("GITHUB_TOKEN", cfg["token"]), ("GITHUB_REPO", cfg["repo"]), ("ACTION_PASSPHRASE", cfg["phrase"])) if not v]


def _call(method: str, path: str, cfg: dict, params: dict | None = None, body: dict | None = None) -> tuple[int, object, dict]:
    url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
    headers = {"Authorization": f"Bearer {cfg['token']}", "Accept": "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28", "User-Agent": USER_AGENT}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            status, raw, hdrs = r.status, r.read(2_000_000), dict(r.headers.items())
    except urllib.error.HTTPError as e:
        status, raw, hdrs = e.code, e.read(20_000), dict(e.headers.items())
    hdrs = {k.lower(): v for k, v in hdrs.items()}
    try:
        return status, json.loads(raw or b"null"), hdrs
    except ValueError:
        return status, {"message": raw[:200].decode("utf-8", "replace")}, hdrs


def _http_problem(st: int, obj: object, hdrs: dict) -> dict:
    msg = obj.get("message") if isinstance(obj, dict) else None
    if st == 401:
        return _fail("auth_failed", "GitHub refused the token (HTTP 401).",
                     "Check GITHUB_TOKEN in Vercel. It may have expired or been revoked: create a new fine-grained token, then redeploy.")
    if st in (403, 429) and hdrs.get("x-ratelimit-remaining") == "0":
        return _fail("provider_rate_limited", "GitHub is rate limiting this token. Wait a few minutes.")
    if st == 403:
        return _fail("forbidden", f"GitHub says the token isn't allowed to do this (HTTP 403{': ' + str(msg) if msg else ''}).",
                     "Give the fine-grained token Repository permissions > Issues: Read and write for this repository.")
    if st == 404:
        return _fail("not_found", "GitHub can't find the repository for this token (HTTP 404).",
                     "Check GITHUB_REPO (owner/name) and that the token's 'Only select repositories' includes it.")
    if st == 410:
        return _fail("issues_disabled", "Issues are turned off in this repository (HTTP 410).",
                     "Turn on Issues in the repository's Settings > General > Features.")
    return _fail("github_error", f"GitHub answered with HTTP {st}{': ' + str(msg) if msg else ''}.")


def status() -> dict:
    """Connection check for the panel: repository, Issues on/off, token type and expiry, what the token can see. Never the token."""
    cfg = config()
    missing = missing_settings(cfg)
    out = {"ok": True, "configured": not missing, "missing": missing}
    if not (cfg["token"] and cfg["repo"]):
        return out
    if not REPO_RE.match(cfg["repo"]):
        out.update(configured=False, problem="GITHUB_REPO should look like owner/name, e.g. octocat/my-repo.")
        return out
    try:
        st, repo, hdrs = _call("GET", f"/repos/{cfg['repo']}", cfg)
        if st != 200 or not isinstance(repo, dict):
            out.update(configured=False, problem=_http_problem(st, repo, hdrs)["error"]); return out
        ist, issues, ihdrs = _call("GET", f"/repos/{cfg['repo']}/issues", cfg, {"state": "all", "per_page": "1"})
    except (TimeoutError, OSError):
        out.update(configured=False, problem="GitHub didn't answer. Try again in a moment."); return out
    scopes = hdrs.get("x-oauth-scopes")
    out.update(repository={"full_name": repo.get("full_name"), "private": repo.get("private"), "archived": repo.get("archived"),
                           "has_issues": repo.get("has_issues"), "url": repo.get("html_url")},
               token={"type": "classic (broad scopes; a fine-grained token is recommended)" if scopes is not None else "fine-grained",
                      "classic_scopes": scopes, "expires": hdrs.get("github-authentication-token-expiration") or None,
                      "issues_read": ist == 200,
                      "issues_permission_needed": ihdrs.get("x-accepted-github-permissions")})
    if repo.get("archived"):
        out.update(configured=False, problem="The repository is archived, so no issue can be opened.")
    elif not repo.get("has_issues"):
        out.update(configured=False, problem="Issues are turned off in this repository (Settings > General > Features).")
    elif ist != 200:
        out.update(configured=False, problem=_http_problem(ist, issues, ihdrs)["error"])
    return out


def _find_existing(cfg: dict, request_id: str) -> dict | None:
    st, items, _ = _call("GET", f"/repos/{cfg['repo']}/issues", cfg, {"state": "all", "per_page": "100", "sort": "created", "direction": "desc"})
    if st == 200 and isinstance(items, list):
        for i in items:
            if not i.get("pull_request") and MARKER + request_id in (i.get("body") or ""):
                return i
    return None


def create(raw: bytes, phrase: str) -> tuple[int, dict]:
    try:
        req = json.loads(raw or b"{}")
    except ValueError:
        req = None
    if not isinstance(req, dict):
        return 400, _fail("bad_request", "Send JSON with title, body and request_id.")
    title = str(req.get("title") or "").strip()
    body = str(req.get("body") or "").strip()
    request_id = str(req.get("request_id") or "").lower()
    if not title or len(title) > MAX_TITLE or "\n" in title:
        return 400, _fail("bad_title", f"The title must be one line of 1\u2013{MAX_TITLE} characters.")
    if not body or len(body) > MAX_BODY:
        return 400, _fail("bad_body", f"The description must be 1\u2013{MAX_BODY} characters.")
    if not UUID_RE.match(request_id):
        return 400, _fail("bad_request", "Missing request marker. Reload the page and try again.")

    cfg = config()
    missing = missing_settings(cfg)
    if missing:
        return 503, _fail("not_configured", "GitHub isn't configured on the server yet. No issue was opened.",
                          f"Set {', '.join(missing)} in Vercel > Settings > Environment Variables, then redeploy.")
    if not REPO_RE.match(cfg["repo"]):
        return 503, _fail("not_configured", "GITHUB_REPO should look like owner/name. No issue was opened.")
    if not phrase or not hmac.compare_digest(phrase.encode(), cfg["phrase"].encode()):
        return 403, _fail("bad_phrase", "The access phrase is wrong. No issue was opened.")

    full_body = f"{body}\n\n---\n{MARKER}{request_id}"
    try:
        existing = _find_existing(cfg, request_id)
        if existing:
            return 200, {"ok": True, "status": "already_created", "number": existing.get("number"), "url": existing.get("html_url"),
                         "title": existing.get("title"), "request_id": request_id, "repo": cfg["repo"]}
        st, issue, hdrs = _call("POST", f"/repos/{cfg['repo']}/issues", cfg, body={"title": title, "body": full_body})
    except (TimeoutError, OSError):
        return 504, _fail("uncertain", "No answer from GitHub, so it's unknown whether the issue was opened.",
                          "Open the repository's Issues tab first. Pressing Create again with the same text is safe: the server finds the marker and won't duplicate it.")
    if st != 201 or not isinstance(issue, dict) or not issue.get("number"):
        p = _http_problem(st, issue, hdrs)
        p["error"] += " No issue is known to be opened."
        return (503 if p["code"] == "provider_rate_limited" else 502), p
    return 200, {"ok": True, "status": "created", "number": issue["number"], "url": issue.get("html_url"),
                 "title": issue.get("title"), "request_id": request_id, "repo": cfg["repo"]}


def lookup(number: str) -> tuple[int, dict]:
    """Fresh read of an issue: where it is and what it says, plus state/assignees/labels/comments."""
    if not re.fullmatch(r"[1-9][0-9]{0,8}", number or ""):
        return 400, _fail("bad_number", "That isn't an issue number.")
    cfg = config()
    if not (cfg["token"] and REPO_RE.match(cfg["repo"])):
        return 503, _fail("not_configured", "GitHub isn't configured on the server yet.")
    try:
        st, i, hdrs = _call("GET", f"/repos/{cfg['repo']}/issues/{number}", cfg)
    except (TimeoutError, OSError):
        return 504, _fail("timeout", "GitHub didn't answer. Try again in a moment.")
    if st != 200 or not isinstance(i, dict):
        return (404 if st == 404 else 502), _http_problem(st, i, hdrs)
    return 200, {"ok": True, "repo": cfg["repo"], "number": i.get("number"), "title": i.get("title"), "body": i.get("body"),
                 "url": i.get("html_url"), "state": i.get("state"), "state_reason": i.get("state_reason"),
                 "is_pull_request": bool(i.get("pull_request")), "assignees": [a.get("login") for a in i.get("assignees") or []],
                 "labels": [l.get("name") for l in i.get("labels") or []], "comments": i.get("comments"),
                 "created_at": i.get("created_at"), "updated_at": i.get("updated_at"), "closed_at": i.get("closed_at")}
