-- Exercise "Save a justified numeric change": protected writeback of one course rule.
-- Field: golf.dim_course.max_off_tier_holes (how many holes may play one tier off the course target).
-- It feeds golf.kpi_course_fit (course_fits) and golf.course_changes_needed (changes_needed / holes_to_change),
-- so a change shows up on the overview, the course page and the hole pages.
-- All data is SYNTHETIC. RAW-style golf.* tables keep RLS with no policies.

-- 1) stale-edit protection: a revision number per course rule set
alter table golf.dim_course add column if not exists rules_revision int not null default 1;
alter table golf.dim_course add column if not exists rules_updated_at timestamptz;

-- 2) audit log: every saved change with old/new value, reason, source context and the request marker
create table if not exists golf.course_rule_change (
  change_id       bigint generated always as identity primary key,
  request_id      uuid not null unique,                 -- request marker: replaying it never writes twice
  course_id       text not null references golf.dim_course(course_id),
  field           text not null,
  old_value       numeric not null,
  new_value       numeric not null,
  revision_before int not null,
  revision_after  int not null,
  reason          text not null check (length(btrim(reason)) between 15 and 500),
  source_context  text,
  changed_at      timestamptz not null default now()
);
alter table golf.course_rule_change enable row level security;

-- 3) read (browser may call): current value, revision and recent changes for one course
create or replace function public.golf_course_rules(p_course text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when c.course_id is null then null else jsonb_build_object(
    'course_id', c.course_id, 'course_name', c.course_name, 'target_tier', c.target_tier,
    'max_off_tier_holes', c.max_off_tier_holes, 'rules_revision', c.rules_revision, 'rules_updated_at', c.rules_updated_at,
    'changes', coalesce((select jsonb_agg(jsonb_build_object(
        'change_id', l.change_id, 'request_id', l.request_id, 'field', l.field, 'old_value', l.old_value, 'new_value', l.new_value,
        'revision_after', l.revision_after, 'reason', l.reason, 'source_context', l.source_context, 'changed_at', l.changed_at)
        order by l.change_id desc)
      from (select * from golf.course_rule_change x where x.course_id = c.course_id order by x.change_id desc limit 5) l), '[]'::jsonb)) end
  from (select 1) one left join golf.dim_course c on c.course_id = p_course
$$;

-- 4) write (server only): validated, stale-checked, logged, idempotent
create or replace function public.golf_set_max_off_tier(
  p_course text, p_new int, p_expected_old int, p_expected_revision int,
  p_reason text, p_request_id uuid, p_source_context text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  c golf.dim_course%rowtype;
  prior golf.course_rule_change%rowtype;
  n_holes int;
begin
  -- same request marker already applied: report it, write nothing
  select * into prior from golf.course_rule_change where request_id = p_request_id;
  if found then
    return jsonb_build_object('ok', true, 'status', 'replayed', 'change_id', prior.change_id, 'course_id', prior.course_id,
      'old_value', prior.old_value, 'new_value', prior.new_value, 'revision', prior.revision_after, 'changed_at', prior.changed_at);
  end if;

  select * into c from golf.dim_course where course_id = p_course for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'error', 'Unknown course ' || coalesce(p_course, 'null'));
  end if;
  select count(*) into n_holes from golf.dim_hole where course_id = p_course;

  if p_new is null or p_new < 0 or p_new > n_holes then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'error', format('The value must be a whole number from 0 to %s.', n_holes));
  end if;
  if p_reason is null or length(btrim(p_reason)) < 15 or length(btrim(p_reason)) > 500 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'error', 'Give a reason of 15 to 500 characters.');
  end if;
  -- stale edit: someone saved since this value was read
  if c.rules_revision <> p_expected_revision or c.max_off_tier_holes <> p_expected_old then
    return jsonb_build_object('ok', false, 'status', 'conflict',
      'error', 'The stored value changed since you read it. Nothing was saved.',
      'current_value', c.max_off_tier_holes, 'current_revision', c.rules_revision, 'rules_updated_at', c.rules_updated_at);
  end if;
  if p_new = c.max_off_tier_holes then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'error', 'The new value equals the current value.');
  end if;

  update golf.dim_course
     set max_off_tier_holes = p_new, rules_revision = rules_revision + 1, rules_updated_at = now()
   where course_id = p_course;
  insert into golf.course_rule_change (request_id, course_id, field, old_value, new_value, revision_before, revision_after, reason, source_context)
  values (p_request_id, p_course, 'max_off_tier_holes', c.max_off_tier_holes, p_new, c.rules_revision, c.rules_revision + 1,
          btrim(p_reason), left(p_source_context, 200))
  returning * into prior;

  return jsonb_build_object('ok', true, 'status', 'saved', 'change_id', prior.change_id, 'course_id', p_course,
    'old_value', prior.old_value, 'new_value', prior.new_value, 'revision', prior.revision_after, 'changed_at', prior.changed_at);
end $$;

revoke all on function public.golf_course_rules(text) from public;
grant execute on function public.golf_course_rules(text) to anon, authenticated, service_role;
-- the write function is NOT callable with the public (publishable) key; only the server's secret key may call it
revoke all on function public.golf_set_max_off_tier(text, int, int, int, text, uuid, text) from public, anon, authenticated;
grant execute on function public.golf_set_max_off_tier(text, int, int, int, text, uuid, text) to service_role;
