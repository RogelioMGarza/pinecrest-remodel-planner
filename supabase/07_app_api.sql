-- Read-only API for the web app (contract v1.0). The browser may ONLY call these four functions;
-- golf.* tables keep RLS with no policies, so they stay unreadable directly.
-- All data is SYNTHETIC.

create or replace function public.golf_overview(p_from date default '2025-11-01', p_to date default '2026-10-31')
returns jsonb language sql stable security definer set search_path = '' as $$
  with fit as (select * from golf.kpi_course_fit(p_from, p_to)),
  chg as (select * from golf.course_changes_needed(p_from, p_to)),
  hd as (select * from golf.kpi_hole_difficulty(p_from, p_to)),
  sc as (select * from golf.v_score where round_date between p_from and p_to),
  mix as (select course_id, level, count(*) n from sc group by 1, 2)
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to),
    'scores', (select count(*) from sc),
    'rounds', (select count(distinct round_id) from sc),
    'bands', (select jsonb_agg(jsonb_build_object('tier', target_tier, 'min', target_min, 'max', target_max) order by target_min) from golf.dim_course),
    'courses', (select jsonb_agg(jsonb_build_object(
        'course_id', f.course_id, 'course_name', f.course_name, 'target_tier', f.target_tier,
        'target_min', f.target_min, 'target_max', f.target_max, 'target_value', f.target_value,
        'holes_rated', f.holes_rated, 'course_difficulty', round(f.course_difficulty, 3),
        'raw_avg_over_par', (select round(avg(over_par), 3) from sc where sc.course_id = f.course_id),
        'off_tier_holes', f.off_tier_holes, 'holes_two_tiers_away', f.holes_two_tiers_away,
        'course_fits', f.course_fits, 'changes_needed', c.changes_needed,
        'holes_to_change', coalesce(to_jsonb(c.holes_to_change), '[]'::jsonb),
        'scores', (select coalesce(sum(n), 0) from mix where mix.course_id = f.course_id),
        'level_mix', (select jsonb_object_agg(level, n) from mix where mix.course_id = f.course_id),
        'holes', (select jsonb_agg(jsonb_build_object('hole_id', h.hole_id, 'difficulty_index', round(h.difficulty_index, 3),
                    'hole_tier', h.hole_tier, 'tier_gap', h.tier_gap) order by h.hole_id) from hd h where h.course_id = f.course_id)
      ) order by f.course_id) from fit f join chg c on c.course_id = f.course_id));
$$;

create or replace function public.golf_course(p_course text, p_from date default '2025-11-01', p_to date default '2026-10-31')
returns jsonb language sql stable security definer set search_path = '' as $$
  with fit as (select * from golf.kpi_course_fit(p_from, p_to) where course_id = p_course),
  chg as (select * from golf.course_changes_needed(p_from, p_to) where course_id = p_course),
  hd as (select * from golf.kpi_hole_difficulty(p_from, p_to) where course_id = p_course),
  ref as (select case par when 3 then 150 when 4 then 370 else 500 end ref, * from golf.v_hole_features),
  feat as (select hole_id, length_yd - ref as length_over_ref_yd, green_slope_pct, bunker_area_sqm, bunker_count,
                  lake_coverage_pct, river_length_m, river_crossings, elevation_change_ft, dogleg_angle_deg,
                  fairway_width_yd, par, length_yd, hole_number from ref)
  select case when not exists (select 1 from golf.dim_course where course_id = p_course) then null else
  jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to),
    'course', (select to_jsonb(f) || jsonb_build_object('changes_needed', c.changes_needed, 'holes_to_change', coalesce(to_jsonb(c.holes_to_change), '[]'::jsonb))
               from fit f cross join chg c),
    'bands', (select jsonb_agg(jsonb_build_object('tier', target_tier, 'min', target_min, 'max', target_max) order by target_min) from golf.dim_course),
    'holes', (select jsonb_agg(to_jsonb(h) || to_jsonb(ft) order by h.hole_id) from hd h join feat ft using (hole_id)),
    'feature_stats', (select jsonb_build_object(
        'length_over_ref_yd', jsonb_build_object('mean', avg(length_over_ref_yd), 'sd', stddev_pop(length_over_ref_yd)),
        'green_slope_pct', jsonb_build_object('mean', avg(green_slope_pct), 'sd', stddev_pop(green_slope_pct)),
        'bunker_area_sqm', jsonb_build_object('mean', avg(bunker_area_sqm), 'sd', stddev_pop(bunker_area_sqm)),
        'lake_coverage_pct', jsonb_build_object('mean', avg(lake_coverage_pct), 'sd', stddev_pop(lake_coverage_pct)),
        'river_length_m', jsonb_build_object('mean', avg(river_length_m), 'sd', stddev_pop(river_length_m)),
        'elevation_change_ft', jsonb_build_object('mean', avg(elevation_change_ft), 'sd', stddev_pop(elevation_change_ft)),
        'dogleg_angle_deg', jsonb_build_object('mean', avg(dogleg_angle_deg), 'sd', stddev_pop(dogleg_angle_deg))) from feat)
  ) end;
$$;

create or replace function public.golf_hole(p_hole text, p_from date default '2025-11-01', p_to date default '2026-10-31')
returns jsonb language sql stable security definer set search_path = '' as $$
  with sc as (select * from golf.v_score where hole_id = p_hole and round_date between p_from and p_to),
  hd as (select * from golf.kpi_hole_difficulty(p_from, p_to) where hole_id = p_hole)
  select case when not exists (select 1 from golf.dim_hole where hole_id = p_hole) then null else
  jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to),
    'hole', (select to_jsonb(f) from golf.v_hole_features f where f.hole_id = p_hole),
    'course', (select jsonb_build_object('course_id', c.course_id, 'course_name', c.course_name, 'target_tier', c.target_tier,
                 'target_min', c.target_min, 'target_max', c.target_max)
               from golf.dim_course c join golf.dim_hole h using (course_id) where h.hole_id = p_hole),
    'difficulty', (select to_jsonb(hd) from hd),
    'must_change', (select p_hole = any(coalesce(c.holes_to_change, '{}'))
                    from golf.course_changes_needed(p_from, p_to) c join golf.dim_hole h using (course_id) where h.hole_id = p_hole),
    'bands', (select jsonb_agg(jsonb_build_object('tier', target_tier, 'min', target_min, 'max', target_max) order by target_min) from golf.dim_course),
    'levels', (select jsonb_agg(x order by ord) from (
        select array_position(array['Beginner','Intermediate','Advanced'], l.level) ord,
               jsonb_build_object('level', l.level, 'n', count(sc.score_id),
                 'avg_over_par', round(avg(sc.over_par), 3), 'avg_putts', round(avg(sc.putts), 2),
                 'penalty_per_hole', round(avg(sc.penalty_strokes), 3), 'sand_per_hole', round(avg(sc.sand_shots), 3),
                 'gir_pct', round(100 * avg(sc.green_in_regulation::int), 1),
                 'fairway_pct', round(100 * avg(sc.fairway_hit::int), 1),
                 'dist', jsonb_build_object(
                   'le_m1', count(*) filter (where sc.over_par <= -1), 'p0', count(*) filter (where sc.over_par = 0),
                   'p1', count(*) filter (where sc.over_par = 1), 'p2', count(*) filter (where sc.over_par = 2),
                   'p3', count(*) filter (where sc.over_par = 3), 'ge_p4', count(*) filter (where sc.over_par >= 4))) x
        from (values ('Beginner'), ('Intermediate'), ('Advanced')) l(level)
        left join sc on sc.level = l.level group by l.level) y),
    'traps', (select coalesce(jsonb_agg(jsonb_build_object('trap_id', trap_id, 'trap_type', trap_type, 'area_sqm', area_sqm, 'lip_height_m', lip_height_m) order by trap_id), '[]') from golf.dim_sand_trap where hole_id = p_hole),
    'lakes', (select coalesce(jsonb_agg(jsonb_build_object('lake_name', l.lake_name, 'route_coverage_pct', b.route_coverage_pct, 'max_depth_m', l.max_depth_m)), '[]') from golf.bridge_hole_lake b join golf.dim_lake l using (lake_id) where b.hole_id = p_hole),
    'rivers', (select coalesce(jsonb_agg(jsonb_build_object('river_name', r.river_name, 'length_in_hole_m', b.length_in_hole_m, 'crosses_fairway', b.crosses_fairway, 'flow', r.flow)), '[]') from golf.bridge_hole_river b join golf.dim_river r using (river_id) where b.hole_id = p_hole)
  ) end;
$$;

create or replace function public.golf_hole_rounds(p_hole text, p_from date default '2025-11-01', p_to date default '2026-10-31',
  p_level text default null, p_limit int default 25, p_offset int default 0)
returns jsonb language sql stable security definer set search_path = '' as $$
  with sc as (
    select s.score_id, s.round_id, r.round_date, r.tee_time, r.wind_mph, p.player_id, p.player_name, p.level, p.handicap_index,
           s.strokes, h.par, s.strokes - h.par over_par, s.putts, s.penalty_strokes, s.sand_shots, s.fairway_hit, s.green_in_regulation
    from golf.fact_hole_score s join golf.fact_round r using (round_id) join golf.dim_hole h using (hole_id)
    join golf.dim_player p on p.player_id = s.player_id
    where s.hole_id = p_hole and r.round_date between p_from and p_to and (p_level is null or p.level = p_level))
  select jsonb_build_object(
    'total', (select count(*) from sc),
    'rows', coalesce((select jsonb_agg(to_jsonb(x)) from (select * from sc order by round_date desc, tee_time desc, score_id
              limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)) x), '[]'));
$$;

revoke all on function public.golf_overview(date, date), public.golf_course(text, date, date),
  public.golf_hole(text, date, date), public.golf_hole_rounds(text, date, date, text, int, int) from public;
grant execute on function public.golf_overview(date, date), public.golf_course(text, date, date),
  public.golf_hole(text, date, date), public.golf_hole_rounds(text, date, date, text, int, int) to anon, authenticated;
