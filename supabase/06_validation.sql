-- Validation & reconciliation suite (contract v1.0). Read-only. Every row: check, expected, actual, diff, status.
-- Reconciliation scope: Summer 2026 (2026-06-01 .. 2026-08-31), course Meadow (C1).
with
p as (select date '2026-06-01' d_from, date '2026-08-31' d_to, 'C1'::text course),

-- ---------- K1 dimension-side uniqueness ----------
k1 as (
  select 'K1 unique ' || t check_name, n::numeric expected, d::numeric actual from (
    select 'dim_course.course_id' t, count(*) n, count(distinct course_id) d from golf.dim_course union all
    select 'dim_hole.hole_id', count(*), count(distinct hole_id) from golf.dim_hole union all
    select 'dim_player.player_id', count(*), count(distinct player_id) from golf.dim_player union all
    select 'dim_date.date', count(*), count(distinct date) from golf.dim_date union all
    select 'fact_round.round_id', count(*), count(distinct round_id) from golf.fact_round union all
    select 'v_hole_features.hole_id', count(*), count(distinct hole_id) from golf.v_hole_features union all
    select 'fact_hole_score (round_id,hole_id)', count(*), count(distinct (round_id, hole_id)) from golf.fact_hole_score) x),

-- ---------- K2 unmatched keys (child rows with no parent) ----------
k2 as (
  select 'K2 orphans ' || t, 0::numeric, n::numeric from (
    select 'score.round_id' t, count(*) n from golf.fact_hole_score s where not exists (select 1 from golf.fact_round r where r.round_id = s.round_id) union all
    select 'score.hole_id', count(*) from golf.fact_hole_score s where not exists (select 1 from golf.dim_hole h where h.hole_id = s.hole_id) union all
    select 'score.player_id', count(*) from golf.fact_hole_score s where not exists (select 1 from golf.dim_player x where x.player_id = s.player_id) union all
    select 'round.player_id', count(*) from golf.fact_round r where not exists (select 1 from golf.dim_player x where x.player_id = r.player_id) union all
    select 'round.course_id', count(*) from golf.fact_round r where not exists (select 1 from golf.dim_course c where c.course_id = r.course_id) union all
    select 'round.round_date', count(*) from golf.fact_round r where not exists (select 1 from golf.dim_date d where d.date = r.round_date) union all
    select 'hole.course_id', count(*) from golf.dim_hole h where not exists (select 1 from golf.dim_course c where c.course_id = h.course_id) union all
    select 'trap.hole_id', count(*) from golf.dim_sand_trap t where not exists (select 1 from golf.dim_hole h where h.hole_id = t.hole_id) union all
    select 'bridge_lake.hole/lake', count(*) from golf.bridge_hole_lake b where not exists (select 1 from golf.dim_hole h where h.hole_id = b.hole_id) or not exists (select 1 from golf.dim_lake l where l.lake_id = b.lake_id) union all
    select 'bridge_river.hole/river', count(*) from golf.bridge_hole_river b where not exists (select 1 from golf.dim_hole h where h.hole_id = b.hole_id) or not exists (select 1 from golf.dim_river r where r.river_id = b.river_id)) x),

-- ---------- K3 coverage the other way (informational: expected values documented) ----------
k3 as (
  select 'K3 info ' || t, e::numeric, n::numeric from (
    select 'players with no rounds' t, 0 e, count(*) n from golf.dim_player x where not exists (select 1 from golf.fact_round r where r.player_id = x.player_id) union all
    select 'holes with no scores', 0, count(*) from golf.dim_hole h where not exists (select 1 from golf.fact_hole_score s where s.hole_id = h.hole_id) union all
    select 'lakes not on any hole', 0, count(*) from golf.dim_lake l where not exists (select 1 from golf.bridge_hole_lake b where b.lake_id = l.lake_id) union all
    select 'calendar days with no rounds (expected, winter)', (select count(*) from golf.dim_date d where not exists (select 1 from golf.fact_round r where r.round_date = d.date)), (select count(*) from golf.dim_date d where not exists (select 1 from golf.fact_round r where r.round_date = d.date))) x),

-- ---------- K4 row counts before/after each join ----------
k4 as (
  select 'K4 rows ' || t, 18656::numeric, n::numeric from (
    select 'fact_hole_score' t, count(*) n from golf.fact_hole_score union all
    select '+ dim_hole', count(*) from golf.fact_hole_score s join golf.dim_hole h using (hole_id) union all
    select '+ fact_round', count(*) from golf.fact_hole_score s join golf.dim_hole h using (hole_id) join golf.fact_round r using (round_id) union all
    select '+ dim_player', count(*) from golf.fact_hole_score s join golf.dim_hole h using (hole_id) join golf.fact_round r using (round_id) join golf.dim_player x on x.player_id = s.player_id union all
    select '+ dim_date', count(*) from golf.fact_hole_score s join golf.fact_round r using (round_id) join golf.dim_date d on d.date = r.round_date union all
    select '+ v_hole_features', count(*) from golf.fact_hole_score s join golf.v_hole_features f using (hole_id) union all
    select 'v_score', count(*) from golf.v_score) x
  union all
  select 'K4 rows fact + dim_sand_trap (anti-pattern, must inflate)', 18656, count(*) from golf.fact_hole_score s join golf.dim_sand_trap t using (hole_id)),

-- ---------- K5 internal consistency ----------
k5 as (
  select 'K5 ' || t, 0::numeric, n::numeric from (
    select 'score.player_id <> round.player_id' t, count(*) n from golf.fact_hole_score s join golf.fact_round r using (round_id) where s.player_id <> r.player_id union all
    select 'hole.course_id <> round.course_id', count(*) from golf.fact_hole_score s join golf.fact_round r using (round_id) join golf.dim_hole h using (hole_id) where h.course_id <> r.course_id union all
    select 'rounds without exactly 8 scores', count(*) from (select round_id from golf.fact_round r left join golf.fact_hole_score s using (round_id) group by round_id having count(s.score_id) <> 8) x union all
    select 'fairway_hit null on par 4/5 (should be 0)', count(*) from golf.fact_hole_score s join golf.dim_hole h using (hole_id) where h.par > 3 and s.fairway_hit is null union all
    select 'fairway_hit not null on par 3 (should be 0)', count(*) from golf.fact_hole_score s join golf.dim_hole h using (hole_id) where h.par = 3 and s.fairway_hit is not null) x),

-- ---------- R reconciliation: direct source vs model, same period + course ----------
src as (   -- direct from base tables, no views
  select s.strokes, h.par, s.green_in_regulation gir, s.fairway_hit fw, s.hole_id, x.level
  from golf.fact_hole_score s, golf.fact_round r, golf.dim_hole h, golf.dim_player x, p
  where r.round_id = s.round_id and h.hole_id = s.hole_id and x.player_id = s.player_id
    and r.round_date between p.d_from and p.d_to and h.course_id = p.course),
mdl as (   -- through the semantic model
  select v.* from golf.v_score v, p where v.round_date between p.d_from and p.d_to and v.course_id = p.course),
r1 as (
  select 'R1 avg over par numerator (sum strokes-par)' c, (select sum(strokes - par) from src)::numeric e, (select sum(over_par) from mdl)::numeric a union all
  select 'R1 avg over par denominator (scores)', (select count(*) from src), (select count(*) from mdl) union all
  select 'R1 avg over par value', (select round(avg(strokes - par), 6) from src), (select round(avg(over_par), 6) from mdl) union all
  select 'R2 GIR numerator', (select count(*) filter (where gir) from src), (select count(*) filter (where green_in_regulation) from mdl) union all
  select 'R2 GIR denominator', (select count(*) from src), (select count(*) from mdl) union all
  select 'R2 GIR rate %', (select round(100.0 * count(*) filter (where gir) / count(*), 6) from src), (select round(100.0 * avg(green_in_regulation::int), 6) from mdl) union all
  select 'R3 fairway numerator (par 4/5)', (select count(*) filter (where fw) from src where par > 3), (select count(*) filter (where fairway_hit) from mdl) union all
  select 'R3 fairway denominator (par 4/5 only)', (select count(*) from src where par > 3), (select count(fairway_hit) from mdl) union all
  select 'R3 excluded par-3 rows (intentional)', (select count(*) from src where par = 3), (select count(*) - count(fairway_hit) from mdl) union all
  select 'R3 fairway rate %', (select round(100.0 * count(*) filter (where fw) / count(*), 6) from src where par > 3), (select round(100.0 * avg(fairway_hit::int), 6) from mdl) union all
  select 'R4 E04 difficulty index (summer, eligibility off on both sides)',
         (select round(avg(a), 6) from (select level, avg(strokes - par) a from src where hole_id = 'E04' group by level) z),
         (select round(difficulty_index, 6) from golf.kpi_hole_difficulty('2026-06-01', '2026-08-31', 0) where hole_id = 'E04') union all
  select 'R5 Meadow course difficulty (summer, eligibility off on both sides)',
         (select round(avg(i), 6) from (select hole_id, avg(a) i from (select hole_id, level, avg(strokes - par) a from src group by 1, 2) y group by 1) z),
         (select round(course_difficulty, 6) from golf.kpi_course_fit('2026-06-01', '2026-08-31', 0) where course_id = 'C1') union all
  select 'E1 E04 summer Advanced scores (< 30 -> index must be NULL)',
         (select count(*) from src where hole_id = 'E04' and level = 'Advanced'),
         (select min(n) from (select level, count(*) n from golf.v_score where hole_id = 'E04' and round_date between '2026-06-01' and '2026-08-31' group by level) z) union all
  select 'E2 Meadow summer holes returned NULL by the 30-score rule (expect all 8)', 8,
         (select count(*) from golf.kpi_hole_difficulty('2026-06-01', '2026-08-31') where course_id = 'C1' and difficulty_index is null) union all
  select 'R6 full-season function vs view, max |diff| over 24 holes', 0,
         (select max(abs(f.difficulty_index - v.difficulty_index)) from golf.kpi_hole_difficulty() f join golf.v_hole_difficulty v using (hole_id)) union all
  select 'R7 changes needed Meadow/Ridge/Canyon (expect 1/0/3 -> 103)', 103,
         (select sum(changes_needed * case course_id when 'C1' then 100 when 'C2' then 10 else 1 end) from golf.course_changes_needed()) union all
  select 'R8 full-season course difficulty, function vs view, max |diff|', 0,
         (select max(abs(f.course_difficulty - v.course_difficulty)) from golf.kpi_course_fit() f join golf.v_course_fit v using (course_id)) union all
  select 'X1 holes with NULL index in Jan 2026 (<30 scores/level, intentional)',
         (select count(*) from golf.kpi_hole_difficulty('2026-01-01', '2026-01-31') where levels_eligible < 3),
         (select count(*) from golf.kpi_hole_difficulty('2026-01-01', '2026-01-31') where difficulty_index is null)),

allrows as (select * from k1 union all select * from k2 union all select * from k3 union all select * from k4
            union all select * from k5 union all select * from r1)
select check_name, expected, actual, actual - expected as diff,
       case when check_name like '%anti-pattern%' then (case when actual > expected then 'PASS (inflates as expected)' else 'FAIL' end)
            when actual = expected then 'PASS' else 'FAIL' end as status
from allrows;
