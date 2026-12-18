# Guide agent → Switch → Supabase (Session 5, Block 3)

```
Hole page ─POST /api/guide-check─▶ App server ─▶ n8n Webhook ─▶ Guide agent (reads guide v3 with read_project_guide)
                                                                   ▼
                                                            Validate status (Code)
                                                                   ▼
                                                            Route by status (Switch)
                                     ready ─▶ Build final record ─┐        needs_info ─▶ Build draft with question ─┐
                                                                  ▼                                              ▼
                                                        Save result (Supabase)  POST /rest/v1/rpc/golf_save_guide_result
                                                                  ▼ ok                                ▼ error
                                                        Respond: saved id {ok,id,status,branch}    Respond: save failed (502)
                                     invalid (fallback) ─▶ Respond: invalid status (422)   nothing saved
App ─GET /api/guide-result?id=<id>─▶ Supabase golf_guide_result(id) ─▶ panel shows status, reason, question; URL keeps ?result=<id>
```

## In n8n (about 5 minutes)
1. **Credential for Supabase** (Credentials → Create → *Header Auth*): Name `Supabase secret key (apikey)`,
   header **Name** `apikey`, **Value** your project's secret key (Supabase → Project Settings → API Keys → Secret key, `sb_secret_…`).
   It stays in n8n; the app never sees it. The key can only call `golf_save_guide_result`, which only inserts one result row.
2. Open your existing guide-check workflow → **⋯ → Import from file** → `pinecrest-guide-route.workflow.json`
   (or create a new workflow and import it there; then deactivate the old one).
3. Re-select credentials where n8n shows a warning: **Webhook** → *Pinecrest webhook secret*; **Anthropic Chat Model** → your
   Anthropic credential; **Save result (Supabase)** → *Supabase secret key (apikey)*.
4. **Publish/activate**. If the Webhook's production URL changed, update `N8N_GUIDE_WEBHOOK_URL` in Vercel and redeploy.

## Test both branches
- **E04** (Meadow 4, last renovated 2018) → `ready` → *Build final record* → saved, `question` null.
  https://pinecrest-remodel-planner.vercel.app/#/hole/E04
- **E06** (Meadow 6, `last_renovated_year` missing) → `needs_info` → *Build draft with question* → saved with a question.
  https://pinecrest-remodel-planner.vercel.app/#/hole/E06

Press **Check against project guide**. The panel shows the saved id, then reads the row back from Supabase. The URL becomes
`?result=<id>#/hole/E0x`; reload and the same saved row opens again. "Saved results" lists the hole's recent rows.

In n8n → Executions: open each run and look at **Route by status** (which output has the item) and **Save result (Supabase)**
(the `id` returned by the database).

In Supabase → Table Editor → schema `golf` → `guide_results`, or SQL:
`select result_id, source_record_id, status, record_kind, rule_id, reason, question, created_at from golf.guide_results order by created_at desc;`

## Same request twice (AG3)
Each check carries a `request_id` (made by the page, reused if you retry after an error). The Webhook passes it to
**Save result (Supabase)** as `p_request_id`, and `golf_save_guide_result` keeps one row per request: a repeat writes
nothing and returns the first row's id with `"duplicate": true`. The Guide agent's **Max Iterations** is set to 3.
If you imported the workflow before this change, re-import `pinecrest-guide-route.workflow.json` (the old save body
has no `p_request_id`, so the database refuses it).
