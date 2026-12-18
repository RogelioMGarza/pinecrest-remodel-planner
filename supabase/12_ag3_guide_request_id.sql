-- AG3 fix (applied as migration golf_ag3_guide_result_request_id).
-- The same guide check sent twice must give one record, not two.
-- Every save carries a request_id: the page makes one per check and reuses it on a retry; the app server
-- requires it and forwards it to n8n; n8n's "Save result" node passes it as p_request_id.
alter table golf.guide_results add column request_id uuid;
alter table golf.guide_results alter column request_id set not null;
alter table golf.guide_results add constraint guide_results_request_id_key unique (request_id);

drop function public.golf_save_guide_result(text,text,text,text,text,text,date,date);
create function public.golf_save_guide_result(
  p_request_id uuid, p_source_record_id text, p_status text, p_rule_id text, p_reason text,
  p_question text default null, p_guide_version text default null, p_period_from date default null, p_period_to date default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare r golf.guide_results; dup boolean := false;
begin
  if p_request_id is null then
    raise exception 'request_id is required, so a repeated request cannot save twice' using errcode = '22023';
  end if;
  insert into golf.guide_results (request_id, source_record_id, status, record_kind, rule_id, reason, question, guide_version, period_from, period_to)
  values (p_request_id, p_source_record_id, p_status, case when p_status = 'ready' then 'final' else 'draft' end, p_rule_id, p_reason,
          case when p_status = 'ready' then null else nullif(btrim(p_question), '') end, p_guide_version, p_period_from, p_period_to)
  on conflict (request_id) do nothing          -- a repeat writes nothing...
  returning * into r;
  if r.result_id is null then                   -- ...and returns the record already saved for this request
    select * into r from golf.guide_results where request_id = p_request_id;
    dup := true;
  end if;
  return jsonb_build_object('ok', true, 'id', r.result_id, 'status', r.status, 'record_kind', r.record_kind,
                            'created_at', r.created_at, 'duplicate', dup);
end $function$;
revoke all on function public.golf_save_guide_result(uuid,text,text,text,text,text,text,date,date) from public, anon, authenticated;
grant execute on function public.golf_save_guide_result(uuid,text,text,text,text,text,text,date,date) to service_role;

-- Test (rolled back): same request twice -> 1 row, same id, second call duplicate=true;
-- a new request_id -> a second row; no request_id -> refused.
