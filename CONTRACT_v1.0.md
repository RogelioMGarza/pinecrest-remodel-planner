# Project Contract v1.0 — Pinecrest Golf Park Remodel (SYNTHETIC DATA)

| | |
|---|---|
| **Version** | 1.0, frozen 2026-11-10 |
| **Status** | Approved data foundation. Change only through a new version (v1.1…), with the reason logged in §8 |
| **Data** | Synthetic, `generate_data.py` seed `20261110`. Season 2025-11-01 → 2026-10-31 |
| **Implementation** | Supabase project `session01`, schema **`golf`** (tables + views + KPI functions). Local mirror: SQLite via `build_model.py` |
| **App stack** | Vercel (front end) + Supabase (data) |
| **Diagram** | `semantic_model.html` (A: core star schema, B: hole-features sub-model) |

---

## 1. Product brief
- **User:** general manager / remodel lead of Pinecrest Golf Park.
- **Decision:** which course needs the **fewest hole changes** to play at its intended level, which holes they are, and which features to change. Meadow = Easy, Ridge = Medium, Canyon = Hard; 8 holes each.
- **Rule of variety:** a hole may be **one tier** away from its course's level, with at most **2 off-tier holes per course**. The course *average* must sit in its band.
- **Questions:**
  1. *Overview:* which courses fit today, and how many changes does each need?
  2. *Diagnosis:* which holes break the rules, and which features drive their difficulty for each skill level?
  3. *Detail:* the hole's features, its score distribution by level, and the rounds behind it.

## 2. Data dictionary (`golf` schema)

| Table | Grain | Rows | PK | FKs / notes |
|---|---|---|---|---|
| `fact_hole_score` | player × round × hole | 18,656 | `score_id`, unique (`round_id`,`hole_id`) | `round_id`, `hole_id`, `player_id`. Measures: `strokes`, `putts`, `penalty_strokes`, `sand_shots`, `fairway_hit` (NULL on par 3), `green_in_regulation`. CHECK `strokes ≥ putts+penalty+sand+1` |
| `fact_round` (used as dim_round) | round | 2,332 | `round_id` | `player_id`*, `course_id`*, `round_date` → `dim_date`; `tee_time`, `wind_mph`, `temp_c`. *Inactive paths |
| `dim_hole` | hole | 24 | `hole_id` | `course_id`; `par`, `length_yd`, `elevation_change_ft` (+ = uphill), `green_slope_pct`, `dogleg_angle_deg`, `fairway_width_yd` |
| `dim_course` | course | 3 | `course_id` | `target_tier`, `target_min`, `target_max`, `target_value`, `max_off_tier_holes` |
| `dim_player` | player | 300 | `player_id` | `level`, `handicap_index`, `age`, `member_since` |
| `dim_date` | day | 365 | `date` | month, quarter, season, weekday |
| `dim_sand_trap` | trap | 63 | `trap_id` | `hole_id`; `area_sqm`, `trap_type`, `lip_height_m` |
| `dim_lake` / `dim_river` | lake / river | 3 / 2 | `lake_id` / `river_id` | names, size, depth/width |
| `bridge_hole_lake` / `bridge_hole_river` | hole × lake / river | 7 / 6 | composite | `route_coverage_pct` / `length_in_hole_m`, `crosses_fairway` |
| `v_hole_features` (view) | hole | 24 | `hole_id` | bridges and traps pre-aggregated: `bunker_count`, `bunker_area_sqm`, `lake_coverage_pct`, `river_length_m`, `river_crossings` |

## 3. Relationships
- **Active, single direction (one → many, filters flow to the fact):**
  - `dim_course → dim_hole → fact_hole_score`
  - `v_hole_features → fact_hole_score`
  - `dim_date → fact_round → fact_hole_score`
  - `dim_player → fact_hole_score`
- **Inactive:** `dim_player → fact_round` and `dim_course → fact_round`. Both are validated equal to the active paths (K5).
- **Detail only, never joined to scores:** `dim_sand_trap`, `bridge_hole_lake` / `dim_lake`, `bridge_hole_river` / `dim_river`. Joining scores to traps directly inflates rows from 18,656 to 46,112 and strokes ×2.63.

## 4. KPI definitions

| KPI | Formula | Unit | Additive? | Null / zero rule |
|---|---|---|---|---|
| **K1 Avg strokes over par** | `SUM(strokes − par) / COUNT(scores)` | strokes per hole | No (ratio) | 0 scores → NULL ("No rounds") |
| **K2 Hole Difficulty Index** | mean of avg-over-par for Beginner, Intermediate and Advanced | strokes over par per hole | No | Any level with fewer than **30** scores in the period → NULL ("Insufficient data") |
| **K3 Course Difficulty** | mean of the 8 hole indices (equal weight per hole) | strokes over par per hole | No | Any hole NULL → NULL |
| **K4 Course Fit** | course average in `[target_min, target_max)` AND no hole 2 tiers away AND off-tier holes ≤ 2 | yes/no | Count of fitting courses only | NULL if K3 is NULL |
| **K5 Changes Needed** | greedy minimum: (a) holes 2 tiers away, (b) off-tier holes beyond 2 (furthest first), (c) more holes until the average is in band. A changed hole is assumed to reach `target_value` | holes | **Yes**, across courses | NULL if K4 is NULL |

- **Tier bands:** Easy `[0, 1.2)` · Medium `[1.2, 1.9)` · Hard `[1.9, ∞)`.
- **Supporting rates:**
  - GIR % = `COUNT(gir) / COUNT(*)`
  - Fairway % = `COUNT(fairway_hit) / COUNT(fairway_hit IS NOT NULL)`, par 4/5 only
  - Penalty rate and putts per hole are also tracked.
- **Time basis:** `fact_round.round_date`. The default period is the full season.

**Where each KPI is computed (Supabase):**

| KPI | Full season (view) | Period-filtered (function) |
|---|---|---|
| K1 | `v_score` | `v_score` filtered by `round_date` |
| K2 | `v_hole_difficulty` | `kpi_hole_difficulty(p_from, p_to, p_min_scores = 30)` |
| K3, K4 | `v_course_fit` | `kpi_course_fit(p_from, p_to, p_min_scores = 30)` |
| K5 | — | `course_changes_needed(p_from, p_to)` |

## 5. Approved results (full season)

| Course | Difficulty | Fits | Changes | Holes |
|---|---|---|---|---|
| Meadow (Easy) | 1.0617 | No | **1** | E04 (2.10, Hard: green slope 5.5%) |
| Ridge (Medium) | 1.5432 | **Yes** | 0 | — (M02 Easy and M06 Hard are the 2 allowed off-tier holes) |
| Canyon (Hard) | 1.8270 | No | **3** | H02, H05, H08 (all play Easy) |

Total strokes 102,631. Raw over-par averages are biased by player mix (Meadow 68% beginner rounds, Canyon 51% advanced), which is why K2 is skill-adjusted.

## 6. Validation results (Supabase, 2026-11-10; `supabase/06_validation.sql`)

**Keys and joins: all PASS**

| Check | Result |
|---|---|
| K1 dimension-side uniqueness (7 keys incl. fact grain) | count = distinct on all |
| K2 unmatched keys (10 FK paths) | 0 orphans on all |
| K3 coverage | 0 players without rounds, 0 holes without scores, 0 unused lakes. 9 calendar days have no rounds (winter, expected) |
| K4 row counts through each join (hole, round, player, date, v_hole_features, v_score) | 18,656 at every step. Anti-pattern trap join = 46,112 (inflates, as documented) |
| K5 consistency | score↔round player and course paths agree; every round has 8 scores; `fairway_hit` NULL exactly on par 3 |

**Reconciliation: direct from base tables vs. through the model.** Scope: **Summer 2026 (2026-06-01 → 08-31), course Meadow, all levels.**

| KPI | Part | Direct source | Model | Diff |
|---|---|---|---|---|
| K1 Avg over par | numerator Σ(strokes − par) | 4,292 | 4,292 | 0 |
| | denominator (scores) | 2,768 | 2,768 | 0 |
| | value | 1.550578 | 1.550578 | 0 |
| GIR % | numerator | 698 | 698 | 0 |
| | denominator | 2,768 | 2,768 | 0 |
| | rate | 25.216763 % | 25.216763 % | 0 |
| Fairway % | numerator | 1,136 | 1,136 | 0 |
| | denominator (par 4/5) | 2,076 | 2,076 | 0 |
| | excluded par-3 rows (intentional) | 692 | 692 | 0 |
| | rate | 54.720617 % | 54.720617 % | 0 |
| K2 E04 index (eligibility off on both sides) | value | 2.096366 | 2.096366 | 0 |
| K3 Meadow difficulty (eligibility off on both sides) | value | 1.060221 | 1.060221 | 0 |
| Full-season function vs. view | 24 hole indices, 3 course values | — | — | max 0 |
| K5 Changes Needed | Meadow / Ridge / Canyon | 1 / 0 / 3 | 1 / 0 / 3 | 0 |

**Intentional exclusions (verified):**
- `fairway_hit` is NULL on all par-3 rows (4,664 in the season, 692 in the scope above). These rows are left out of both the fairway numerator and denominator.
- **K2 eligibility:** in Summer 2026, Advanced players logged only 22 scores on E04, so all 8 Meadow holes correctly return NULL. In January 2026, all 24 holes return NULL.

## 7. Implications for the app (carry into design)
1. **Default period = full season.** Periods shorter than about 6 months can't rate Meadow, because too few advanced players play it. The app must show **"Insufficient data — widen the period"**, never 0 and never a misleading number.
2. Show K2 next to the level breakdown and the n per level, so users can see why a value is NULL.
3. A *level* filter turns K2 into a "Beginner view" average (label it that way). A *player* filter is disabled on K2–K5.
4. Label **SYNTHETIC DATA** on every screen. Link to the assumptions in `DATA_DICTIONARY.md`.
5. Access for the app is not configured yet. The `golf` tables have RLS with no policies, and the schema isn't exposed to the API. The app block must add **read-only** access to the views and functions.

## 8. Change log
| Version | Date | Change | Reason |
|---|---|---|---|
| 0.9 | 2026-11-10 | Tier bands set to 1.2 / 1.9; E04, E07, H03, H06 hole features tuned | Calibrate the planted patterns to the scoring model |
| 1.0 | 2026-11-10 | Added `p_min_scores` to `kpi_course_fit`; split reconciliation into an arithmetic check (threshold off) and an eligibility check | First run of R4/R5 showed model NULL vs. source 2.096366. Investigated: the cause was the 30-score eligibility rule (Advanced n = 22), not a formula error. The metric definition was kept unchanged |

---

## Project context: paste into every later prompt
```
PROJECT: Pinecrest Golf Park remodel app (SYNTHETIC data, label it everywhere). Contract v1.0.
USER/DECISION: Club GM decides which of 3 courses (Meadow=Easy, Ridge=Medium, Canyon=Hard; 8 holes each)
needs the FEWEST hole changes to fit its tier; which holes; which features to change.
RULES: hole difficulty tiers Easy<1.2, Medium 1.2-1.9, Hard>=1.9 (skill-adjusted strokes over par/hole).
Course fits = course avg in band AND no hole 2 tiers off AND <=2 off-tier holes.
DATA (Supabase project session01, schema golf): fact_hole_score (player x round x hole, 18,656) ->
fact_round as dim_round (2,332) -> dim_date; dim_hole (24) -> dim_course (3); dim_player (300);
v_hole_features (1 row/hole: bunkers, lake %, river m). Traps/lakes/rivers are detail-only (never join to scores).
KPIs: K1 avg over par; K2 Hole Difficulty Index = mean of 3 level averages, NULL if any level <30 scores;
K3 Course Difficulty = mean of 8 holes; K4 Course Fit; K5 Changes Needed (only additive KPI).
FUNCTIONS: kpi_hole_difficulty(from,to,min=30), kpi_course_fit(from,to,min=30), course_changes_needed(from,to).
DEFAULT PERIOD: full season 2025-11-01..2026-10-31; short periods -> "Insufficient data".
EXPECTED: Meadow 1.06 (1 change: E04 green slope), Ridge 1.54 fits, Canyon 1.83 (3: H02,H05,H08).
STACK: Vercel + Supabase. App needs read-only access to golf views/functions (not yet configured).
LEVELS: L1 overview (3 course cards) -> L2 diagnostics (hole tiers, feature drivers by level) -> L3 hole detail (features, score distribution, rounds).
```
