# n8n connection test — Pinecrest Remodel Planner

The app's **Test connection** button sends a project name to an n8n workflow through the app's own server.
The workflow greets the project with **Claude (Anthropic Chat Model)** using your Anthropic credential in n8n and returns the greeting.
A free fallback that uses Groq instead is in `pinecrest-greeting.groq.workflow.json` (same nodes, Groq Chat Model).

```
Browser ──POST /api/n8n-test {projectName}──▶ App server (Vercel function / local server.py)
                                                 │ reads N8N_WEBHOOK_URL + N8N_WEBHOOK_SECRET from env
                                                 ▼
                         n8n Webhook (Header Auth) ─▶ Has project name? ─▶ Greet project (Basic LLM Chain + Anthropic Chat Model)
                                                                │ no                    │ ok                │ error
                                                                ▼                       ▼                   ▼
                                                   Respond 400              Respond 200 {greeting}   Respond 502 {error}
```

The browser never sees the webhook URL or the secret. All values below are **placeholders**: replace them with your own.

## 1. Import the workflow
n8n → **Workflows → Add workflow → ⋯ menu → Import from file** → choose `pinecrest-greeting.workflow.json` (this folder).
The two credential IDs in the file are placeholders, so n8n will show the Webhook and Anthropic nodes with a credential warning until you pick your own (step 2).

## 2. Where to map each value

### Node 1 — **Webhook**
| Field in n8n | Set it to |
|---|---|
| HTTP Method | `POST` |
| Path | `pinecrest-greeting` |
| Authentication | `Header Auth` |
| Credential for Header Auth | **Create new credential** → type *Header Auth* → Name: `X-Webhook-Secret` · Value: `<LONG_RANDOM_SECRET>` → save as **Pinecrest webhook secret** |
| Respond | `Using 'Respond to Webhook' Node` |

Generate the secret once, for example:
```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```
The same value goes into the app's `N8N_WEBHOOK_SECRET` (step 3).

### Node 2 — **Has project name?** (IF)
| Field | Value |
|---|---|
| Value 1 (expression) | `{{ ($json.body.projectName ?? '').toString().trim() }}` |
| Operator | *String → is not empty* |
| true output → | **Greet project** |
| false output → | **Respond: missing name** |

The incoming JSON body `{"projectName": "..."}` arrives under `$json.body` in n8n.

### Node 3 — **Greet project** (Basic LLM Chain)
| Field | Value |
|---|---|
| Source for Prompt | `Define below` |
| Prompt (expression) | `Write one short, friendly greeting (max 25 words) welcoming the project named "{{ $json.body.projectName.toString().trim().slice(0, 80) }}". Reply with the greeting only, no quotes.` |
| Settings → On Error | `Continue (using error output)`: this creates the second (error) output |
| Success output → | **Respond: greeting** |
| Error output → | **Respond: model error** |

### Node 4 — **Anthropic Chat Model** (sub-node attached to *Model* on Greet project)
| Field | Value |
|---|---|
| Credential to connect with | **Anthropic account**: Credentials → Create credential → *Anthropic* → API Key: `sk-ant-YOUR_ANTHROPIC_KEY`; the key stays in n8n |
| Model | `claude-opus-5-5` (set *By ID* if it isn't in the list) |
| Options → Maximum Number of Tokens | `1000` (Claude thinks briefly before answering; a greeting uses far less) |
| Options → Sampling Temperature / Top K / Top P / Thinking | **leave unset**: current Claude models reject these settings |

The Anthropic account needs API credits (console.anthropic.com → Settings → Billing); a claude.ai subscription doesn't cover API use.
A greeting costs about half a cent. If the node fails with an error mentioning `temperature`, `top_p` or `thinking`, n8n sent one of
those settings: clear it in Options, or pick another Claude model in the list.

**Free fallback:** import `pinecrest-greeting.groq.workflow.json` instead. It uses a *Groq Chat Model* node with your Groq
credential (`gsk_YOUR_GROQ_KEY`), model `openai/gpt-oss-120b`. Everything else is identical.

### Node 5 — **Respond: greeting** (Respond to Webhook)
| Field | Value |
|---|---|
| Respond With | `JSON` |
| Response Body (expression) | `{{ { "ok": true, "projectName": $('Webhook').item.json.body.projectName.toString().trim(), "greeting": $json.text.trim() } }}` |
| Options → Response Code | `200` |

`$json.text` is the Basic LLM Chain's output field.

### Node 6 — **Respond: model error**
| Field | Value |
|---|---|
| Respond With | `JSON` |
| Response Body | `{{ { "ok": false, "error": "The model call failed: " + ($json.error?.message ?? $json.error ?? "unknown error") } }}` |
| Response Code | `502` |

### Node 7 — **Respond: missing name**
| Field | Value |
|---|---|
| Respond With | `JSON` |
| Response Body | `{{ { "ok": false, "error": "projectName is required" } }}` |
| Response Code | `400` |

## 3. Connect the app (server-side environment variables)
Click **Active** (top right of the workflow) and copy the **Production URL** from the Webhook node. It contains `/webhook/`, **not** `/webhook-test/`.

| Variable | Value | Where |
|---|---|---|
| `N8N_WEBHOOK_URL` | `https://<YOUR_N8N_HOST>/webhook/pinecrest-greeting` | local: `golf-remodel/app/.env` · online: Vercel → Settings → Environment Variables |
| `N8N_WEBHOOK_SECRET` | `<LONG_RANDOM_SECRET>` (same as the Header Auth *Value*) | same |
| `N8N_SECRET_HEADER` | optional, default `X-Webhook-Secret` (must equal the Header Auth *Name*) | same |
| `N8N_TIMEOUT_SECONDS` | optional, default `25` | same |

Restart `server.py` (local) or redeploy (Vercel) after changing them.

## 4. Contract between the app and n8n
Request (sent by the app's server):
```http
POST <N8N_WEBHOOK_URL>
Content-Type: application/json
X-Webhook-Secret: <N8N_WEBHOOK_SECRET>

{"projectName": "Pinecrest Remodel Planner"}
```
Success response the app expects: `200` with `{"ok": true, "projectName": "...", "greeting": "..."}`.
Anything else is shown as an error with a hint:

| What happens | What the app shows |
|---|---|
| Env vars missing | "The n8n connection isn't configured on the server" + which variable |
| Wrong secret (n8n 401/403) | "n8n rejected the secret" |
| 404 | "No active webhook at this URL": the workflow is inactive or the Test URL was used |
| `{"ok": false, "error": ...}` / 4xx / 5xx | The workflow's own error message, or the HTTP status |
| No `greeting` field | "n8n answered but without a greeting" |
| Slow or unreachable | Timeout / "Could not reach n8n" |

## 5. Try it without the app
```bash
curl -i -X POST "https://<YOUR_N8N_HOST>/webhook/pinecrest-greeting" -H "Content-Type: application/json" -H "X-Webhook-Secret: <LONG_RANDOM_SECRET>" -d "{\"projectName\":\"Pinecrest Remodel Planner\"}"
```
