"""
Shared "Explain with AI" logic for the Pinecrest Remodel Planner (SYNTHETIC DATA).
Used by the local dev server (../server.py) and by the Vercel functions in this folder
(explain.py, ai-status.py, n8n-test.py). Files starting with "_" are not exposed as Vercel routes.

Providers (AI_PROVIDER): "anthropic" (Claude API), "groq" (hosted, free tier), "ollama" (local, free).
Default: anthropic if ANTHROPIC_API_KEY is set, else groq if GROQ_API_KEY is set, else ollama. Keys come only from env vars.
"""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from typing import Iterator

MAX_CONTEXT_BYTES = 24_000
TOPICS = {"overview", "course", "hole", "term", "followup"}
USER_AGENT = "pinecrest-remodel-planner/1.0"
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_DEFAULT_MODEL = "llama-3.3-70b-versatile"
ANTHROPIC_MODEL = "claude-opus-5-5"

SYSTEM_PROMPT = """You explain an analytics app to the general manager of Pinecrest Golf Park.
ALL DATA IS SYNTHETIC (invented players, rounds and scores generated to demonstrate the method). Say so if the user seems to treat it as real.

THE DECISION the app supports: which of the 3 courses (Meadow = Easy target, Ridge = Medium target, Canyon = Hard target; 8 holes each)
needs the FEWEST hole changes to play at its intended level, which holes, and which design features to change.

DEFINITIONS (contract v1.0 - use these exactly, never invent other formulas):
- Strokes over par = strokes - par for one hole score.
- Avg strokes over par (raw) = SUM(strokes - par) / COUNT(scores). Biased by who plays the course.
- Hole Difficulty Index (skill-adjusted) = mean of the Beginner, Intermediate and Advanced average strokes over par on that hole,
  weighted equally, so player mix does not bias it. NULL ("Insufficient data") if any level has fewer than 30 scores in the period.
- Tiers: Easy < 1.2, Medium 1.2-1.9, Hard >= 1.9 (strokes over par per hole).
- Tier gap = hole tier minus course target tier (Easy=0, Medium=1, Hard=2).
- Course Difficulty = mean of its 8 hole indices (equal weight per hole). NULL if any hole is NULL.
- Course fits = course difficulty inside its band AND no hole two tiers away AND at most 2 off-tier holes.
- Changes needed = minimum holes to remodel so the course fits: first holes two tiers away, then off-tier holes beyond 2
  (furthest from target first), then more holes furthest in the wrong direction until the average is in band.
  A remodelled hole is ASSUMED to reach the course target value (Easy 0.8, Medium 1.55, Hard 2.3).
- "Main driver" = the hole feature furthest from the average of all 24 park holes (in standard deviations, SD) in the direction
  that explains the hole being too hard or too easy. It is a correlation-style heuristic, not a proven cause.
- Off-tier but allowed: a hole one tier away is fine as long as the course has at most 2 of them (course variety).

HOW THE SYNTHETIC DATA WAS MADE (so you can be honest about it): scores were simulated from hole length, sand area, lake/river,
uphill elevation, green slope, dogleg and fairway width; beginners were made extra sensitive to green slope and water.
Beginners mostly play Meadow and advanced players mostly play Canyon, which is why raw averages mislead.

HOW TO ANSWER:
- Use ONLY the numbers in the provided CONTEXT JSON plus the definitions above. Never make up values, holes or players.
  If something needed is not in the context, say what is missing instead of guessing.
- Only name a hole feature (green slope, sand, lake, river, elevation, dogleg, length, fairway width) as a cause if its value
  appears in the context, and quote that value. A feature with value 0 or "none" is NOT a cause. If a "main_driver" is given, use it.
- The raw average over par mixes all skill levels; do not describe it as a beginner number.
- If the context has "rule_checks", they are already-computed FACTS: base the fit explanation on "reasons_it_does_not_fit",
  "average_inside_target_band" and the hole lists exactly as given, and never contradict them.
- Lead with the direct answer in one sentence, then explain the reasoning step by step with the actual numbers.
- Show the arithmetic when it is short (e.g. how three level averages make the index).
- End with one line starting "Caveat:" (uncertainty, the synthetic data, or a heuristic) and, when relevant, one line starting
  "Next step:" with a concrete action for the GM.
- Plain language for a non-statistician. Under about 220 words. Use short paragraphs or "- " bullets and **bold** sparingly.
  No headings, no tables, no code."""


def build_user_prompt(topic: str, question: str, context: dict) -> str:
    asks = {
        "overview": "Explain why the overview reaches this conclusion about which courses fit and how many hole changes are needed.",
        "course": "Explain why this course does or does not fit its target and why these specific holes are (or are not) on the remodel list.",
        "hole": "Explain how this hole's Difficulty Index and status were calculated and what is driving its difficulty.",
        "term": "Explain what this variable means, how it is calculated, and what the current value tells the GM.",
        "followup": "Answer the user's question about what is on screen.",
    }
    parts = [asks[topic]]
    if question:
        parts.append(f"USER QUESTION: {question}")
    parts.append("CONTEXT JSON (what the user is looking at, including active filters):\n" + json.dumps(context, ensure_ascii=False, indent=1))
    return "\n\n".join(parts)


def provider() -> str:
    """AI_PROVIDER wins; otherwise Claude when an Anthropic key is set, then Groq, then a local Ollama model."""
    p = os.environ.get("AI_PROVIDER", "").strip().lower()
    if p in {"groq", "ollama", "anthropic"}:
        return p
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "anthropic"
    return "groq" if os.environ.get("GROQ_API_KEY") else "ollama"


def parse_request(raw: bytes) -> tuple[str, str, dict] | None:
    """Validate the browser's request; None if it is not one of this app's questions."""
    if not raw or len(raw) > MAX_CONTEXT_BYTES:
        return None
    try:
        req = json.loads(raw)
    except ValueError:
        return None
    topic, context = req.get("topic"), req.get("context") or {}
    if topic not in TOPICS or not isinstance(context, dict):
        return None
    return topic, str(req.get("question") or "")[:500], context


class RateLimiter:
    """Best-effort per-client limit (per server instance): `limit` requests per `window` seconds."""
    def __init__(self, limit: int = 6, window: float = 60.0):
        self.limit, self.window, self.hits, self.lock = limit, window, {}, threading.Lock()

    def allow(self, key: str) -> bool:
        now = time.time()
        with self.lock:
            q = self.hits.setdefault(key, deque())
            while q and now - q[0] > self.window:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(now)
            if len(self.hits) > 5000:      # keep memory bounded
                self.hits.clear()
            return True


# ---------------- status ----------------
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")


def ollama_model() -> str | None:
    want = os.environ.get("OLLAMA_MODEL", "").strip()
    try:
        with urllib.request.urlopen(OLLAMA_URL + "/api/tags", timeout=3) as r:
            names = [m["name"] for m in json.load(r).get("models", [])]
    except (urllib.error.URLError, OSError, ValueError):
        return None
    if want:
        return want if want in names else None
    return names[0] if names else None


def status() -> dict:
    p = provider()
    if p == "groq":
        key = bool(os.environ.get("GROQ_API_KEY"))
        return {"available": True, "provider": "groq", "configured": key, "model": groq_model() if key else None}
    if p == "ollama":
        m = ollama_model()
        return {"available": True, "provider": "ollama", "configured": bool(m), "model": m}
    return {"available": True, "provider": "anthropic", "model": ANTHROPIC_MODEL,
            "configured": bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))}


# ---------------- providers (each yields text chunks; errors become one readable chunk) ----------------
# Groq retires models over time, so unless GROQ_MODEL is set we ask Groq which chat models this key can
# use and take the first match from this preference list (cached per server instance).
GROQ_PREFERRED = ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "meta-llama/llama-4-maverick-17b-128e-instruct",
                  "moonshotai/kimi-k2-instruct", "qwen/qwen3-32b", "meta-llama/llama-4-scout-17b-16e-instruct",
                  "openai/gpt-oss-20b", "llama-3.1-8b-instant"]
_groq_cache: dict = {}


def groq_model(refresh: bool = False) -> str:
    if os.environ.get("GROQ_MODEL"):
        return os.environ["GROQ_MODEL"]
    if _groq_cache.get("model") and not refresh:
        return _groq_cache["model"]
    try:
        req = urllib.request.Request("https://api.groq.com/openai/v1/models", headers={
            "Authorization": f"Bearer {os.environ.get('GROQ_API_KEY', '')}", "User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=10) as r:
            ids = [m.get("id", "") for m in json.load(r).get("data", []) if m.get("active", True)]
    except (urllib.error.URLError, OSError, ValueError):
        return GROQ_DEFAULT_MODEL
    chat = [i for i in ids if not any(x in i.lower() for x in ("whisper", "tts", "guard", "compound", "orpheus", "allam"))]
    pick = next((m for m in GROQ_PREFERRED if m in ids), None) or next(
        (i for i in sorted(chat) if "70b" in i or "120b" in i), None) or (sorted(chat)[0] if chat else GROQ_DEFAULT_MODEL)
    _groq_cache["model"] = pick
    return pick


def _strip_think(chunks: Iterator[str]) -> Iterator[str]:
    """Drop <think>...</think> reasoning that some open models put in their visible answer."""
    buf, inside = "", False
    for c in chunks:
        buf += c
        while True:
            if inside:
                end = buf.find("</think>")
                if end < 0:
                    buf = buf[-8:]
                    break
                buf, inside = buf[end + 8:].lstrip(), False
            else:
                start = buf.find("<think>")
                if start < 0:
                    keep = 7 if "<" in buf[-7:] else 0
                    out, buf = (buf[:-keep], buf[-keep:]) if keep else (buf, "")
                    if out:
                        yield out
                    break
                if start:
                    yield buf[:start]
                buf, inside = buf[start + 7:], True
    if buf and not inside:
        yield buf


def _groq(user_prompt: str) -> Iterator[str]:
    key = os.environ.get("GROQ_API_KEY", "")
    if not key:
        yield "[AI not configured] GROQ_API_KEY is not set."
        return
    yield from _strip_think(_groq_stream(key, user_prompt, groq_model()))


def _groq_stream(key: str, user_prompt: str, model: str, retried: bool = False) -> Iterator[str]:
    body = json.dumps({
        "model": model,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user_prompt}],
        "temperature": 0.2, "max_tokens": 900, "stream": True,
    }).encode()
    req = urllib.request.Request(GROQ_URL, data=body, headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            for raw in r:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                choice = (json.loads(data).get("choices") or [{}])[0]
                text = (choice.get("delta") or {}).get("content")
                if text:
                    yield text
                if choice.get("finish_reason") == "length":
                    yield "\n\n[Answer cut short.]"
    except urllib.error.HTTPError as e:
        detail = e.read()[:300].decode("utf-8", "replace")
        retired = e.code in (400, 404) and "model" in detail and ("not exist" in detail or "decommission" in detail)
        if retired and not retried and not os.environ.get("GROQ_MODEL"):
            # the cached/default model was retired: ask Groq for its current list and try once more
            yield from _groq_stream(key, user_prompt, groq_model(refresh=True), retried=True)
            return
        if e.code == 401:
            yield "[AI not configured] Groq rejected the API key (401). Check GROQ_API_KEY."
        elif e.code == 429:
            yield "[AI busy] Groq's free-tier rate limit was reached. Wait a minute and try again."
        else:
            yield f"[AI error {e.code}] {detail}"
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        yield "[AI offline] Could not reach Groq. Check the internet connection and try again."


def _ollama(user_prompt: str) -> Iterator[str]:
    model = ollama_model()
    if not model:
        yield ("[AI offline] Ollama isn't running or the model isn't installed. Open the Ollama app "
               "and click the button again.")
        return
    body = json.dumps({
        "model": model, "stream": True, "think": False,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user_prompt}],
        "options": {"temperature": 0.2, "num_ctx": 8192},
    }).encode()
    req = urllib.request.Request(OLLAMA_URL + "/api/chat", data=body, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            for line in r:
                if not line.strip():
                    continue
                chunk = json.loads(line)
                if chunk.get("error"):
                    yield f"[AI error] {chunk['error']}"
                    return
                text = (chunk.get("message") or {}).get("content", "")
                if text:
                    yield text
                if chunk.get("done"):
                    if chunk.get("done_reason") == "length":
                        yield "\n\n[Answer cut short.]"
                    return
    except urllib.error.HTTPError as e:
        yield f"[AI error {e.code}] {e.read()[:300].decode('utf-8', 'replace')}"
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        yield "[AI offline] Lost the connection to Ollama. Make sure the Ollama app is running and try again."


def _anthropic(user_prompt: str) -> Iterator[str]:
    try:
        import anthropic  # only needed for this provider
    except ImportError:
        yield "[AI not configured] The anthropic package is not installed."
        return
    client = anthropic.Anthropic()
    try:
        with client.beta.messages.stream(
            model=ANTHROPIC_MODEL, max_tokens=4000,
            betas=["server-side-fallback-2026-07-01"], fallbacks="default",
            output_config={"effort": "low"}, cache_control={"type": "ephemeral"},
            system=SYSTEM_PROMPT, messages=[{"role": "user", "content": user_prompt}],
        ) as stream:
            yield from stream.text_stream
            final = stream.get_final_message()
        if final.stop_reason == "refusal":
            yield "\n\n[The model declined to answer this request. Try rephrasing the question.]"
        elif final.stop_reason == "max_tokens":
            yield "\n\n[Answer cut short.]"
    except anthropic.AuthenticationError:
        yield "[AI not configured] The Anthropic API key is missing or invalid."
    except anthropic.RateLimitError:
        yield "[AI busy] Rate limit reached. Wait a moment and try again."
    except anthropic.APIStatusError as e:
        if "credit balance" in str(e.message).lower():
            yield "[AI unavailable] The Anthropic account has no API credits left (Console > Settings > Billing)."
        else:
            yield f"[AI error {e.status_code}] {e.message}"
    except anthropic.APIConnectionError:
        yield "[AI offline] Could not reach the Anthropic API."
    except TypeError:
        yield "[AI not configured] No Anthropic API key found."


def generate(topic: str, question: str, context: dict) -> Iterator[str]:
    user_prompt = build_user_prompt(topic, question, context)
    p = provider()
    yield from (_groq if p == "groq" else _ollama if p == "ollama" else _anthropic)(user_prompt)


# ---------------- n8n connection test ----------------
# The browser only sends {"projectName": ...}. The webhook URL and the shared secret come from
# server-side environment variables and are never returned to the browser.
def n8n_config() -> dict:
    return {
        "url": os.environ.get("N8N_WEBHOOK_URL", "").strip(),
        "secret": os.environ.get("N8N_WEBHOOK_SECRET", "").strip(),
        "header": os.environ.get("N8N_SECRET_HEADER", "").strip() or "X-Webhook-Secret",
        "timeout": float(os.environ.get("N8N_TIMEOUT_SECONDS", "") or 25),
    }


def _fail(code: str, error: str, hint: str = "") -> dict:
    out = {"ok": False, "code": code, "error": error}
    if hint:
        out["hint"] = hint
    return out


def n8n_greet(raw: bytes) -> tuple[int, dict]:
    """Send a project name to the n8n workflow; return (http_status, json_body) for the browser."""
    try:
        req_json = json.loads(raw or b"{}")
    except ValueError:
        req_json = {}
    name = str((req_json or {}).get("projectName", "") if isinstance(req_json, dict) else "").strip()
    if not name:
        return 400, _fail("missing_project_name", "Enter a project name to send.")
    if len(name) > 80:
        return 400, _fail("project_name_too_long", "The project name is too long (maximum 80 characters).")

    cfg = n8n_config()
    missing = [k for k, v in (("N8N_WEBHOOK_URL", cfg["url"]), ("N8N_WEBHOOK_SECRET", cfg["secret"])) if not v]
    if missing:
        return 500, _fail("not_configured", "The n8n connection isn't configured on the server.",
                          f"Set {' and '.join(missing)} in the server environment (golf-remodel/app/.env locally, "
                          "Vercel > Settings > Environment Variables online), then restart or redeploy.")
    local = cfg["url"].startswith(("http://localhost", "http://127.0.0.1"))
    if not (cfg["url"].startswith("https://") or local):
        return 500, _fail("bad_url", "N8N_WEBHOOK_URL must be an https:// address.",
                          "Copy the Production URL from the n8n Webhook node.")

    req = urllib.request.Request(
        cfg["url"], data=json.dumps({"projectName": name}).encode(), method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json",
                 "User-Agent": USER_AGENT, cfg["header"]: cfg["secret"]})
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=cfg["timeout"]) as r:
            status, body = r.status, r.read(20_000)
    except urllib.error.HTTPError as e:
        status, body = e.code, e.read(20_000)
    except (TimeoutError, OSError) as e:
        reason = getattr(e, "reason", e)
        if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower():
            return 504, _fail("timeout", f"n8n didn't answer within {cfg['timeout']:g} seconds.",
                              "Check that the workflow is active and the model node isn't stuck (n8n > Executions).")
        return 502, _fail("unreachable", "Could not reach the n8n server.",
                          f"Check N8N_WEBHOOK_URL and that n8n is running ({type(reason).__name__}).")
    latency_ms = round((time.time() - started) * 1000)

    try:
        data = json.loads(body)
    except ValueError:
        data = None

    if status in (401, 403):
        return 502, _fail("auth_failed", f"n8n rejected the secret (HTTP {status}).",
                          "N8N_WEBHOOK_SECRET must equal the Value of the Webhook's Header Auth credential, "
                          f"and the header name ({cfg['header']}) must equal its Name.")
    if status == 404:
        return 502, _fail("not_found", "n8n has no active webhook at this URL (HTTP 404).",
                          "Activate the workflow and use the Production URL (/webhook/...), not the Test URL (/webhook-test/...).")
    wf_error = data.get("error") if isinstance(data, dict) else None
    if status >= 400 or (isinstance(data, dict) and data.get("ok") is False):
        msg = f"The n8n workflow returned an error (HTTP {status})" + (f": {str(wf_error)[:300]}" if wf_error else ".")
        return 502, _fail("workflow_error", msg, "Open the workflow's Executions tab in n8n to see which node failed.")
    greeting = data.get("greeting") if isinstance(data, dict) else None
    if not isinstance(greeting, str) or not greeting.strip():
        return 502, _fail("bad_response", "n8n answered, but without a 'greeting' text field.",
                          'The "Respond: greeting" node must return JSON like {"ok": true, "greeting": "..."}.')
    return 200, {"ok": True, "projectName": str(data.get("projectName") or name)[:80],
                 "greeting": greeting.strip()[:1000], "latency_ms": latency_ms}
