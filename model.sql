-- Pinecrest Golf Park (SYNTHETIC) -- semantic layer views.
-- Written in portable SQL (runs on SQLite via build_model.py; ports to Postgres/Supabase unchanged
-- except CREATE VIEW -> CREATE OR REPLACE VIEW).

-- 1. Pre-aggregate the bridges and sand traps to ONE ROW PER HOLE.
--    Scores must never join to bridge_hole_lake / bridge_hole_river / dim_sand_trap directly,
--    because that multiplies score rows (one copy per trap/lake/river).
DROP VIEW IF EXISTS v_hole_features;
CREATE VIEW v_hole_features AS
SELECT h.hole_id, h.course_id, h.hole_number, h.par, h.length_yd, h.elevation_change_ft,
       h.green_slope_pct, h.dogleg_angle_deg, h.fairway_width_yd,
       COALESCE(l.lake_count, 0)          AS lake_count,
       COALESCE(l.lake_coverage_pct, 0)   AS lake_coverage_pct,
       COALESCE(r.river_count, 0)         AS river_count,
       COALESCE(r.river_length_m, 0)      AS river_length_m,
       COALESCE(r.river_crossings, 0)     AS river_crossings,
       COALESCE(t.bunker_count, 0)        AS bunker_count,
       COALESCE(t.bunker_area_sqm, 0)     AS bunker_area_sqm
FROM dim_hole h
LEFT JOIN (SELECT hole_id, COUNT(*) lake_count, SUM(route_coverage_pct) lake_coverage_pct
           FROM bridge_hole_lake GROUP BY hole_id) l ON l.hole_id = h.hole_id
LEFT JOIN (SELECT hole_id, COUNT(*) river_count, SUM(length_in_hole_m) river_length_m,
                  SUM(CASE WHEN crosses_fairway IN (1, 'True', 'true') THEN 1 ELSE 0 END) river_crossings
           FROM bridge_hole_river GROUP BY hole_id) r ON r.hole_id = h.hole_id
LEFT JOIN (SELECT hole_id, COUNT(*) bunker_count, SUM(area_sqm) bunker_area_sqm
           FROM dim_sand_trap GROUP BY hole_id) t ON t.hole_id = h.hole_id;

-- 2. Score-level view: fact + the single active path to each dimension (all many-to-one).
DROP VIEW IF EXISTS v_score;
CREATE VIEW v_score AS
SELECT s.score_id, s.round_id, s.player_id, s.hole_id,
       h.course_id,                       -- course comes from the HOLE (active path)
       r.round_date, r.wind_mph,          -- time comes from the ROUND
       p.level,
       h.par, s.strokes, s.strokes - h.par AS over_par,
       s.putts, s.penalty_strokes, s.sand_shots, s.fairway_hit, s.green_in_regulation
FROM fact_hole_score s
JOIN dim_hole   h ON h.hole_id   = s.hole_id
JOIN fact_round r ON r.round_id  = s.round_id
JOIN dim_player p ON p.player_id = s.player_id;

-- 3. KPI building block: average over par per hole x skill level.
DROP VIEW IF EXISTS v_hole_level;
CREATE VIEW v_hole_level AS
SELECT hole_id, level, COUNT(*) AS n_scores, AVG(over_par) AS avg_over_par
FROM v_score GROUP BY hole_id, level;

-- 4. KPI: Hole Difficulty Index (skill-adjusted) + tier.
--    Eligibility: every one of the 3 levels needs >= 30 scores, otherwise the index is NULL.
DROP VIEW IF EXISTS v_hole_difficulty;
CREATE VIEW v_hole_difficulty AS
WITH agg AS (
  SELECT f.hole_id, f.course_id,
         SUM(hl.n_scores) AS n_scores,
         SUM(CASE WHEN hl.n_scores >= 30 THEN 1 ELSE 0 END) AS levels_eligible,
         AVG(hl.avg_over_par) AS mean_of_levels,
         MAX(CASE WHEN hl.level = 'Beginner'     THEN hl.avg_over_par END) AS beginner_over_par,
         MAX(CASE WHEN hl.level = 'Intermediate' THEN hl.avg_over_par END) AS intermediate_over_par,
         MAX(CASE WHEN hl.level = 'Advanced'     THEN hl.avg_over_par END) AS advanced_over_par
  FROM v_hole_features f LEFT JOIN v_hole_level hl ON hl.hole_id = f.hole_id
  GROUP BY f.hole_id, f.course_id
), idx AS (
  SELECT a.*, CASE WHEN levels_eligible = 3 THEN mean_of_levels END AS difficulty_index
  FROM agg a
)
SELECT i.hole_id, i.course_id, i.n_scores, i.levels_eligible,
       i.beginner_over_par, i.intermediate_over_par, i.advanced_over_par,
       (SELECT AVG(over_par) FROM v_score v WHERE v.hole_id = i.hole_id) AS raw_avg_over_par,
       i.difficulty_index,
       b.target_tier AS hole_tier,
       c.target_tier AS course_target_tier,
       (CASE b.target_tier WHEN 'Easy' THEN 0 WHEN 'Medium' THEN 1 WHEN 'Hard' THEN 2 END)
     - (CASE c.target_tier WHEN 'Easy' THEN 0 WHEN 'Medium' THEN 1 WHEN 'Hard' THEN 2 END) AS tier_gap
FROM idx i
JOIN dim_course c ON c.course_id = i.course_id
LEFT JOIN dim_course b ON i.difficulty_index >= b.target_min AND i.difficulty_index < b.target_max;

-- 5. KPI: Course difficulty + fit rules (equal weight per HOLE, not per score).
DROP VIEW IF EXISTS v_course_fit;
CREATE VIEW v_course_fit AS
SELECT c.course_id, c.course_name, c.target_tier, c.target_min, c.target_max, c.target_value,
       COUNT(d.hole_id)                                  AS holes,
       COUNT(d.difficulty_index)                         AS holes_rated,
       CASE WHEN COUNT(d.difficulty_index) = COUNT(d.hole_id) THEN AVG(d.difficulty_index) END AS course_difficulty,
       SUM(CASE WHEN d.tier_gap <> 0 THEN 1 ELSE 0 END)  AS off_tier_holes,
       SUM(CASE WHEN ABS(d.tier_gap) >= 2 THEN 1 ELSE 0 END) AS holes_two_tiers_away,
       CASE WHEN COUNT(d.difficulty_index) < COUNT(d.hole_id) THEN NULL
            WHEN AVG(d.difficulty_index) >= c.target_min AND AVG(d.difficulty_index) < c.target_max
             AND SUM(CASE WHEN ABS(d.tier_gap) >= 2 THEN 1 ELSE 0 END) = 0
             AND SUM(CASE WHEN d.tier_gap <> 0 THEN 1 ELSE 0 END) <= c.max_off_tier_holes
            THEN 1 ELSE 0 END                            AS course_fits
FROM dim_course c LEFT JOIN v_hole_difficulty d ON d.course_id = c.course_id
GROUP BY c.course_id;
