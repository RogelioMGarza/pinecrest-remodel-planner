-- AI suggestions (Session 4, "AI proposes, you approve"). Applied as migrations golf_ai_suggestion_log + golf_ai_decisions_fingerprint.
-- Every Approve/Reject decision is logged with who decided and when. All data is SYNTHETIC.
create table if not exists golf.ai_suggestion_log (
  log_id          bigint generated always as identity primary key,
  proposal_id     uuid not null unique,            -- one decision per proposal; also the action's request marker
  rule            text not null,
  finding         jsonb not null,
  proposed_action text not null check (proposed_action in ('email','numeric_change','trello_task','github_issue')),
  draft           jsonb not null,
  decision        text not null check (decision in ('approved','rejected')),
  decided_by      text not null check (length(btrim(decided_by)) between 2 and 60),
  decided_at      timestamptz not null default now(),
  result          jsonb,
  model           text
);
alter table golf.ai_suggestion_log enable row level security;

-- write: server only (secret key). Idempotent on proposal_id.
create or replace function public.golf_log_ai_decision(
  p_proposal_id uuid, p_rule text, p_finding jsonb, p_action text, p_draft jsonb,
  p_decision text, p_decided_by text, p_result jsonb, p_model text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r golf.ai_suggestion_log;
begin
  insert into golf.ai_suggestion_log (proposal_id, rule, finding, proposed_action, draft, decision, decided_by, result, model)
  values (p_proposal_id, p_rule, p_finding, p_action, p_draft, p_decision, btrim(p_decided_by), p_result, p_model)
  on conflict (proposal_id) do nothing
  returning * into r;
  if r.log_id is null then
    select * into r from golf.ai_suggestion_log where proposal_id = p_proposal_id;
    return jsonb_build_object('ok', true, 'status', 'already_logged', 'log_id', r.log_id, 'decision', r.decision,
                              'decided_by', r.decided_by, 'decided_at', r.decided_at);
  end if;
  return jsonb_build_object('ok', true, 'status', 'logged', 'log_id', r.log_id, 'decision', r.decision,
                            'decided_by', r.decided_by, 'decided_at', r.decided_at);
end $$;
revoke all on function public.golf_log_ai_decision(uuid,text,jsonb,text,jsonb,text,text,jsonb,text) from public, anon, authenticated;
grant execute on function public.golf_log_ai_decision(uuid,text,jsonb,text,jsonb,text,text,jsonb,text) to service_role;

-- read: recent decisions for the card (browser may call)
create or replace function public.golf_ai_decisions(p_limit int default 5)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('log_id', l.log_id, 'proposal_id', l.proposal_id, 'action', l.proposed_action,
           'decision', l.decision, 'decided_by', l.decided_by, 'decided_at', l.decided_at, 'result', l.result,
           'course', l.finding->>'course', 'fingerprint', l.finding->>'fingerprint') order by l.log_id desc), '[]'::jsonb)
  from (select * from golf.ai_suggestion_log order by log_id desc limit least(greatest(coalesce(p_limit,5),1),20)) l
$$;
revoke all on function public.golf_ai_decisions(int) from public;
grant execute on function public.golf_ai_decisions(int) to anon, authenticated, service_role;
