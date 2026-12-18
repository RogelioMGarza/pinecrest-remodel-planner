-- Period-filtered KPI functions (what the app calls when the user changes the date filter).
-- Defaults = full season, so calling with no arguments equals the v_* views.

create or replace function golf.kpi_hole_difficulty(
  p_from date default '2025-11-01', p_to date default '2026-10-31', p_min_scores int default 30)
returns table (hole_id text, course_id text, n_scores bigint, levels_eligible bigint,
               beginner_over_par numeric, intermediate_over_par numeric, advanced_over_par numeric,
               raw_avg_over_par numeric, difficulty_index numeric, hole_tier text, tier_gap int)
language sql stable security invoker set search_path = '' as $$
  with s as (select v.hole_id, v.level, v.over_par from golf.v_score v where v.round_date between p_from and p_to),
  hl as (select s.hole_id, s.level, count(*) n, avg(s.over_par) a from s group by 1, 2),
  raw as (select s.hole_id, avg(s.over_par) r from s group by 1),
  agg as (
    select h.hole_id, h.course_id, coalesce(sum(hl.n), 0)::bigint n_scores,
           count(*) filter (where hl.n >= p_min_scores) levels_eligible,
           avg(hl.a) m,
           max(hl.a) filter (where hl.level = 'Beginner') b,
           max(hl.a) filter (where hl.level = 'Intermediate') i,
           max(hl.a) filter (where hl.level = 'Advanced') ad
    from golf.dim_hole h left join hl on hl.hole_id = h.hole_id
    group by h.hole_id, h.course_id)
  select a.hole_id, a.course_id, a.n_scores, a.levels_eligible, a.b, a.i, a.ad, raw.r,
         case when a.levels_eligible = 3 then a.m end,
         t.target_tier,
         array_position(array['Easy','Medium','Hard'], t.target_tier)
       - array_position(array['Easy','Medium','Hard'], c.target_tier)
  from agg a
  join golf.dim_course c on c.course_id = a.course_id
  left join raw on raw.hole_id = a.hole_id
  left join golf.dim_course t on (case when a.levels_eligible = 3 then a.m end) >= t.target_min
                             and (case when a.levels_eligible = 3 then a.m end) <  t.target_max
$$;

drop function if exists golf.kpi_course_fit(date, date);
create or replace function golf.kpi_course_fit(p_from date default '2025-11-01', p_to date default '2026-10-31',
                                               p_min_scores int default 30)
returns table (course_id text, course_name text, target_tier text, target_min numeric, target_max numeric,
               target_value numeric, max_off_tier_holes int, holes bigint, holes_rated bigint,
               course_difficulty numeric, off_tier_holes bigint, holes_two_tiers_away bigint, course_fits boolean)
language sql stable security invoker set search_path = '' as $$
  select c.course_id, c.course_name, c.target_tier, c.target_min, c.target_max, c.target_value, c.max_off_tier_holes,
         count(d.hole_id), count(d.difficulty_index),
         case when count(d.difficulty_index) = count(d.hole_id) then avg(d.difficulty_index) end,
         count(*) filter (where d.tier_gap <> 0),
         count(*) filter (where abs(d.tier_gap) >= 2),
         case when count(d.difficulty_index) < count(d.hole_id) then null
              else (avg(d.difficulty_index) >= c.target_min and avg(d.difficulty_index) < c.target_max
                    and count(*) filter (where abs(d.tier_gap) >= 2) = 0
                    and count(*) filter (where d.tier_gap <> 0) <= c.max_off_tier_holes) end
  from golf.dim_course c left join golf.kpi_hole_difficulty(p_from, p_to, p_min_scores) d on d.course_id = c.course_id
  group by c.course_id
$$;

drop function if exists golf.course_changes_needed();
create or replace function golf.course_changes_needed(p_from date default '2025-11-01', p_to date default '2026-10-31')
returns table (course_id text, changes_needed int, holes_to_change text[])
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  c record; must text[]; pick text; sim_avg numeric; dir int;
begin
  for c in select * from golf.kpi_course_fit(p_from, p_to) order by 1 loop
    if c.course_difficulty is null then
      course_id := c.course_id; changes_needed := null; holes_to_change := null; return next; continue;
    end if;
    select coalesce(array_agg(d.hole_id), '{}') into must from golf.kpi_hole_difficulty(p_from, p_to) d
      where d.course_id = c.course_id and abs(d.tier_gap) >= 2;
    must := must || coalesce((select array_agg(x.hole_id) from (
              select d.hole_id from golf.kpi_hole_difficulty(p_from, p_to) d where d.course_id = c.course_id and abs(d.tier_gap) = 1
              order by abs(d.difficulty_index - c.target_value) desc offset c.max_off_tier_holes) x), '{}');
    loop
      select avg(case when d.hole_id = any(must) then c.target_value else d.difficulty_index end) into sim_avg
        from golf.kpi_hole_difficulty(p_from, p_to) d where d.course_id = c.course_id;
      exit when sim_avg >= c.target_min and sim_avg < c.target_max;
      dir := case when sim_avg >= c.target_max then 1 else -1 end;
      pick := null;
      select d.hole_id into pick from golf.kpi_hole_difficulty(p_from, p_to) d
        where d.course_id = c.course_id and not d.hole_id = any(must)
        order by (d.difficulty_index - c.target_value) * dir desc limit 1;
      exit when pick is null;
      must := must || pick;
    end loop;
    course_id := c.course_id; changes_needed := cardinality(must);
    holes_to_change := (select array_agg(h order by h) from unnest(must) h);
    return next;
  end loop;
end $$;
