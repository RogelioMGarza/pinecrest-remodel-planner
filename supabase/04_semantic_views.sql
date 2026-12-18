-- Semantic layer in Postgres (same logic as ../model.sql, which runs on SQLite).
create or replace view golf.v_hole_features with (security_invoker = true) as
select h.hole_id, h.course_id, h.hole_number, h.par, h.length_yd, h.elevation_change_ft,
       h.green_slope_pct, h.dogleg_angle_deg, h.fairway_width_yd,
       coalesce(l.lake_count, 0) as lake_count, coalesce(l.lake_coverage_pct, 0) as lake_coverage_pct,
       coalesce(r.river_count, 0) as river_count, coalesce(r.river_length_m, 0) as river_length_m,
       coalesce(r.river_crossings, 0) as river_crossings,
       coalesce(t.bunker_count, 0) as bunker_count, coalesce(t.bunker_area_sqm, 0) as bunker_area_sqm
from golf.dim_hole h
left join (select hole_id, count(*) lake_count, sum(route_coverage_pct) lake_coverage_pct
           from golf.bridge_hole_lake group by hole_id) l on l.hole_id = h.hole_id
left join (select hole_id, count(*) river_count, sum(length_in_hole_m) river_length_m,
                  count(*) filter (where crosses_fairway) river_crossings
           from golf.bridge_hole_river group by hole_id) r on r.hole_id = h.hole_id
left join (select hole_id, count(*) bunker_count, sum(area_sqm) bunker_area_sqm
           from golf.dim_sand_trap group by hole_id) t on t.hole_id = h.hole_id;

create or replace view golf.v_score with (security_invoker = true) as
select s.score_id, s.round_id, s.player_id, s.hole_id, h.course_id, r.round_date, r.wind_mph, p.level,
       h.par, s.strokes, s.strokes - h.par as over_par, s.putts, s.penalty_strokes, s.sand_shots,
       s.fairway_hit, s.green_in_regulation
from golf.fact_hole_score s
join golf.dim_hole h on h.hole_id = s.hole_id
join golf.fact_round r on r.round_id = s.round_id
join golf.dim_player p on p.player_id = s.player_id;

create or replace view golf.v_hole_level with (security_invoker = true) as
select hole_id, level, count(*) as n_scores, avg(over_par) as avg_over_par
from golf.v_score group by hole_id, level;

create or replace view golf.v_hole_difficulty with (security_invoker = true) as
with agg as (
  select f.hole_id, f.course_id,
         sum(hl.n_scores) as n_scores,
         count(*) filter (where hl.n_scores >= 30) as levels_eligible,
         avg(hl.avg_over_par) as mean_of_levels,
         max(hl.avg_over_par) filter (where hl.level = 'Beginner')     as beginner_over_par,
         max(hl.avg_over_par) filter (where hl.level = 'Intermediate') as intermediate_over_par,
         max(hl.avg_over_par) filter (where hl.level = 'Advanced')     as advanced_over_par
  from golf.v_hole_features f left join golf.v_hole_level hl on hl.hole_id = f.hole_id
  group by f.hole_id, f.course_id
), idx as (
  select a.*, case when levels_eligible = 3 then mean_of_levels end as difficulty_index from agg a
), raw as (
  select hole_id, avg(over_par) raw_avg_over_par from golf.v_score group by hole_id
)
select i.hole_id, i.course_id, i.n_scores, i.levels_eligible,
       i.beginner_over_par, i.intermediate_over_par, i.advanced_over_par,
       raw.raw_avg_over_par, i.difficulty_index,
       b.target_tier as hole_tier, c.target_tier as course_target_tier,
       array_position(array['Easy','Medium','Hard'], b.target_tier)
     - array_position(array['Easy','Medium','Hard'], c.target_tier) as tier_gap
from idx i
join golf.dim_course c on c.course_id = i.course_id
left join raw on raw.hole_id = i.hole_id
left join golf.dim_course b on i.difficulty_index >= b.target_min and i.difficulty_index < b.target_max;

create or replace view golf.v_course_fit with (security_invoker = true) as
select c.course_id, c.course_name, c.target_tier, c.target_min, c.target_max, c.target_value, c.max_off_tier_holes,
       count(d.hole_id) as holes, count(d.difficulty_index) as holes_rated,
       case when count(d.difficulty_index) = count(d.hole_id) then avg(d.difficulty_index) end as course_difficulty,
       count(*) filter (where d.tier_gap <> 0) as off_tier_holes,
       count(*) filter (where abs(d.tier_gap) >= 2) as holes_two_tiers_away,
       case when count(d.difficulty_index) < count(d.hole_id) then null
            else (avg(d.difficulty_index) >= c.target_min and avg(d.difficulty_index) < c.target_max
                  and count(*) filter (where abs(d.tier_gap) >= 2) = 0
                  and count(*) filter (where d.tier_gap <> 0) <= c.max_off_tier_holes) end as course_fits
from golf.dim_course c left join golf.v_hole_difficulty d on d.course_id = c.course_id
group by c.course_id;

-- KPI 5: Changes Needed (greedy rule from the KPI contract)
create or replace function golf.course_changes_needed()
returns table (course_id text, changes_needed int, holes_to_change text[])
language plpgsql stable security invoker set search_path = '' as $$
#variable_conflict use_column
declare
  c record; must text[]; pick text; sim_avg numeric; dir int;
begin
  for c in select * from golf.v_course_fit order by 1 loop
    if c.course_difficulty is null then
      course_id := c.course_id; changes_needed := null; holes_to_change := null; return next; continue;
    end if;
    select coalesce(array_agg(d.hole_id), '{}') into must
      from golf.v_hole_difficulty d where d.course_id = c.course_id and abs(d.tier_gap) >= 2;
    must := must || coalesce((select array_agg(x.hole_id) from (
              select d.hole_id from golf.v_hole_difficulty d
              where d.course_id = c.course_id and abs(d.tier_gap) = 1
              order by abs(d.difficulty_index - c.target_value) desc
              offset c.max_off_tier_holes) x), '{}');
    loop
      select avg(case when d.hole_id = any(must) then c.target_value else d.difficulty_index end) into sim_avg
        from golf.v_hole_difficulty d where d.course_id = c.course_id;
      exit when sim_avg >= c.target_min and sim_avg < c.target_max;
      dir := case when sim_avg >= c.target_max then 1 else -1 end;
      select d.hole_id into pick from golf.v_hole_difficulty d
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
