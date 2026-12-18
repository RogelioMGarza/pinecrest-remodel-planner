# Project guide check: AI agent with a read tool

The hole page (Level 3) has a **Check against project guide** panel. It sends the selected hole record to an
n8n **AI Agent**. On every run the agent reads the guide file with its **read tool** and applies the named rules.

```
Hole page ──POST /api/guide-check {selection}──▶ App server (Vercel)  reads N8N_GUIDE_WEBHOOK_URL + N8N_WEBHOOK_SECRET
                                                   ▼
        n8n Webhook (Header Auth) ─▶ Guide agent (AI Agent) ─▶ Respond: result {ok, output}
                                        │ model: Anthropic Chat Model
                                        │ tool:  read_project_guide (HTTP GET the guide URL)
                                        └ error ─▶ Respond: agent error (502)
```

| Item | Value |
|---|---|
| Record | one hole, e.g. **E04** (Meadow, hole 4) |
| Guide file | `golf-remodel/app/guide/hole-review-guide.md` |
| Stable guide URL | `https://pinecrest-remodel-planner.vercel.app/guide/hole-review-guide.md` |
| Rules | **R1** complete for a remodel review (7 required fields) · **R2** first missing required field |
| Fields sent | hole_id, course, course_target_tier, par, length_yd, period, difficulty_index, hole_tier, tier_gap, status, score counts and averages per level, green_slope_pct, elevation_change_ft, bunker_count, bunker_area_sqm, lake_coverage_pct, river_length_m, dogleg_angle_deg, fairway_width_yd |

## 1. Import and map the workflow in n8n
Workflows → Create workflow → **⋯ → Import from file** → `pinecrest-guide-check.workflow.json`.

| Node | Field | Set it to |
|---|---|---|
| **Webhook** | HTTP Method / Path | `POST` / `pinecrest-guide-check` (n8n may replace the path with a random ID; that's fine) |
| | Authentication | Header Auth → **the same credential as the greeting workflow** (*Pinecrest webhook secret*) |
| | Respond | Using 'Respond to Webhook' Node |
| **Guide agent** (AI Agent) | Source for Prompt | Define below |
| | Prompt | *(text below)* |
| | Options → System Message | *(text below)* |
| | Settings → On Error | Continue (using error output) |
| **Anthropic Chat Model** (under *Chat Model*) | Credential | your **Anthropic account** credential |
| | Model | `claude-opus-5-5` · Options: Maximum Number of Tokens `2000`, no temperature/top-k/top-p/thinking |
| **read_project_guide** (HTTP Request tool, under *Tool*) | Description | `Reads the Pinecrest project guide (a Markdown file with the named rules R1, R2, ...). Call it on every run before applying any rule. Takes no input.` |
| | Method / URL | `GET` / `https://pinecrest-remodel-planner.vercel.app/guide/hole-review-guide.md` |
| **Respond: result** | Respond With / Body | JSON / `{{ { "ok": true, "output": $json.output } }}` · code 200 |
| **Respond: agent error** | Respond With / Body | JSON / `{{ { "ok": false, "error": "The agent failed: " + ($json.error?.message ?? $json.error ?? "unknown error") } }}` · code 502 |

**Prompt** (the exercise's instruction plus the selection):
```
Read the project guide using the read tool on every run. Apply its named rule to the supplied selection. Return the rule ID, the result and the field or value that supports it. If the guide cannot be read, say the assessment is unavailable.

Selection (JSON):
{{ JSON.stringify($json.body.selection) }}
```

**System Message** (makes the answer machine-readable for the app):
```
You check one selected hole record from the Pinecrest Remodel Planner (synthetic data) against the project guide.
Call the read_project_guide tool first on every run and use only the rules in the text it returns. Never rely on an earlier version of the guide.
Apply every named rule in the guide (R1, R2, ...) to the selection, in order.
Reply with JSON only, no other text:
{"guide_version": "<the guide's Version line>", "results": [{"rule_id": "R1", "result": "<result as the rule defines it>", "evidence": "<the field names or values from the selection that support it>"}]}
If the tool fails or returns no guide text, reply with JSON only: {"assessment": "unavailable", "reason": "<what went wrong>"}
```

**Build it by hand instead** (if the import shows "?" nodes on your n8n version): Webhook → **+ → AI → AI Agent**;
on the agent's **Chat Model +** add *Anthropic Chat Model*; on its **Tool +** add *HTTP Request Tool*, rename it
`read_project_guide`, set the description, GET and URL above; then add the two *Respond to Webhook* nodes.

If the agent node fails with an error about thinking or tool use, switch the chat model to your **Groq** credential
(`openai/gpt-oss-120b`, which supports tools) and run again.

Save → **Publish** → open the Webhook node → copy the **Production URL**.

## 2. Server-side environment variable (Vercel)
| Key | Value |
|---|---|
| `N8N_GUIDE_WEBHOOK_URL` | the agent workflow's Production URL, e.g. `https://<YOUR_N8N_HOST>/webhook/<path>` |
| `N8N_WEBHOOK_SECRET` | already set: the same secret is reused |

Redeploy afterwards (Vercel reads variables at deploy time).

## 3. Check the tool output in an execution
n8n → this workflow → **Executions** → newest run → click **read_project_guide**:
- **Input**: the tool call the agent made.
- **Output**: the exact guide text the tool retrieved. The `Version:` line shows which guide was read.

Click **Guide agent** to see its final `output` (the JSON the app displays), and **Webhook** to see the `selection` sent.

## 4. Change one rule and compare (exercise step 4)
1. Open hole **E04** in the app, press **Check against project guide** → expect `R1 complete`, `R2 none`, guide version 1.
2. Edit `golf-remodel/app/guide/hole-review-guide.md`:
   - change `Version: 1 (2026-12-08)` to `Version: 2 (2026-12-08)`
   - add `- last_inspection_date` as the last R1 field and change "all 7 required fields present" to "all 8 required fields present"
3. Publish the file: redeploy the app. Check `https://pinecrest-remodel-planner.vercel.app/guide/hole-review-guide.md` shows Version 2.
4. Run the same hole again → expect `R1 incomplete (last_inspection_date missing)`, `R2 last_inspection_date`, guide version 2.
5. In both executions, compare the **read_project_guide** output (Version 1 vs Version 2 text) and the two dashboard results.

The app never sends `last_inspection_date` because it doesn't track it, so the new rule makes the same record incomplete.
