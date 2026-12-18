-- Move staged text rows into typed golf.* tables (FK order), then drop the temporary staging tables.
insert into golf.dim_course select course_id, course_name, target_tier, target_min::numeric, target_max::numeric,
  target_value::numeric, max_off_tier_holes::int, holes::int, is_synthetic::boolean from public.golf_stage_dim_course;
insert into golf.dim_hole select hole_id, course_id, hole_number::int, par::int, length_yd::int, elevation_change_ft::int,
  green_slope_pct::numeric, dogleg_angle_deg::int, nullif(fairway_width_yd,'')::numeric, nullif(design_note,'')
  from public.golf_stage_dim_hole;
insert into golf.dim_player select player_id, player_name, age::int, level, handicap_index::numeric, member_since::date,
  is_synthetic::boolean from public.golf_stage_dim_player;
insert into golf.dim_lake select lake_id, lake_name, surface_area_sqm::int, max_depth_m::numeric from public.golf_stage_dim_lake;
insert into golf.dim_river select river_id, river_name, total_length_m::int, avg_width_m::numeric, flow from public.golf_stage_dim_river;
insert into golf.dim_sand_trap select trap_id, hole_id, trap_type, area_sqm::int, lip_height_m::numeric from public.golf_stage_dim_sand_trap;
insert into golf.bridge_hole_lake select hole_id, lake_id, route_coverage_pct::numeric from public.golf_stage_bridge_hole_lake;
insert into golf.bridge_hole_river select hole_id, river_id, length_in_hole_m::int, crosses_fairway::boolean from public.golf_stage_bridge_hole_river;
insert into golf.dim_date select date::date, date_key::int, year::int, month::int, month_name, quarter, weekday,
  is_weekend::boolean, season from public.golf_stage_dim_date;
insert into golf.fact_round select round_id, player_id, course_id, round_date::date, tee_time::time, wind_mph::numeric,
  temp_c::numeric from public.golf_stage_fact_round;
insert into golf.fact_hole_score select score_id, round_id, player_id, hole_id, strokes::int, putts::int,
  penalty_strokes::int, sand_shots::int, nullif(fairway_hit,'')::boolean, green_in_regulation::boolean
  from public.golf_stage_fact_hole_score;

drop table public.golf_stage_bridge_hole_lake, public.golf_stage_bridge_hole_river, public.golf_stage_dim_course,
  public.golf_stage_dim_date, public.golf_stage_dim_hole, public.golf_stage_dim_lake, public.golf_stage_dim_player,
  public.golf_stage_dim_river, public.golf_stage_dim_sand_trap, public.golf_stage_fact_hole_score,
  public.golf_stage_fact_round;
