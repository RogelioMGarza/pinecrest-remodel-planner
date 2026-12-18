# Semantic Model & KPI Contract: Pinecrest Golf Park Remodel (SYNTHETIC DATA)

**Decision supported:** which course needs the fewest hole changes to play at its intended level, and which holes and features to change.
**Implementation:** a logical model over CSV files (`data/`), loaded into SQLite by `build_model.py`, with the semantic layer as SQL views in `model.sql`. The SQL is portable to Supabase/Postgres for the hosted app. Diagram: `semantic_model.html`.

## 1. Tables, grain and keys

| Role | Table | Grain | PK | FKs |
|---|---|---|---|---|
| **Fact** | `fact_hole_score` | player × round × hole | `score_id` (unique on `round_id`+`hole_id`) | `round_id`, `hole_id`, `player_id` |
| Dim (round header) | `fact_round` → used as **dim_round** | round | `round_id` | `player_id`, `course_id`, `round_date` |
| Dim | `dim_hole` | hole | `hole_id` | `course_id` |
| Dim | `dim_course` | course | `course_id` | — |
| Dim | `dim_player` | player | `player_id` | — |
| Dim (time) | `dim_date` | day | `date` | — |
| Dim (detail only) | `dim_sand_trap` | sand trap | `trap_id` | `hole_id` |
| Dim (detail only) | `dim_lake`, `dim_river` | lake / river | `lake_id` / `river_id` | — |
| Bridge | `bridge_hole_lake`, `bridge_hole_river` | hole × lake / river | composite | `hole_id` + `lake_id` / `river_id` |
| **Derived dim** (proposed addition) | `v_hole_features` | hole | `hole_id` | `course_id` |

`fact_round` is named a fact in the files, but the model uses it as a **round dimension** (date, wind, temperature). It holds no measures, and it has a 1:N relationship to the scores. That keeps the model from needing a fact-to-fact join.

## 2. Relationships, cardinality and filter direction

| From (one) | To (many) | Key | Status | Filter direction |
|---|---|---|---|---|
| `dim_course` | `dim_hole` | `course_id` | **active** | course → hole → score |
| `dim_hole` | `fact_hole_score` | `hole_id` | **active** | single (hole → score) |
| `v_hole_features` | `fact_hole_score` | `hole_id` | **active** (1:1 with `dim_hole`) | single |
| `fact_round` (dim_round) | `fact_hole_score` | `round_id` | **active** | single |
| `dim_date` | `fact_round` | `date` = `round_date` | **active** | date → round → score |
| `dim_player` | `fact_hole_score` | `player_id` | **active** | single |
| `dim_player` | `fact_round` | `player_id` | *inactive* | — (would create a second player path) |
| `dim_course` | `fact_round` | `course_id` | *inactive* | — (would create a second course path) |
| `dim_hole` | `dim_sand_trap` | `hole_id` | detail only | hole → trap, **never** trap → score |
| `dim_hole` | `bridge_hole_lake` ← `dim_lake` | `hole_id`, `lake_id` | detail only | single, **no bidirectional** |
| `dim_hole` | `bridge_hole_river` ← `dim_river` | `hole_id`, `river_id` | detail only | single, **no bidirectional** |

Every filter flows one way, from dimensions to the fact. Course and player each have exactly one active path to the scores. The duplicate paths through `fact_round` are marked inactive. The data is validated to agree along both paths (100% match), so the inactive path is redundant rather than conflicting.

## 3. Double-counting risks and how they are handled

| Risk | Evidence (`build_model.py`) | Treatment |
|---|---|---|
| Joining scores to `dim_sand_trap` (1 hole : up to 6 traps) | 269,759 strokes instead of 102,631 (**×2.63**) | Pre-aggregated in `v_hole_features` (`bunker_count`, `bunker_area_sqm`). Scores never join to traps. |
| Joining scores to lake/river bridges (many-to-many) | Same inflation pattern once a hole touches more than one lake or river | Pre-aggregated in `v_hole_features` (`lake_coverage_pct`, `river_length_m`, `river_crossings`) |
| Filtering scores by a lake or river name | Unsupported: it would need a bidirectional bridge | Filter holes by feature value instead (e.g. `lake_coverage_pct > 0`). Lake and river names appear only on the hole detail page. |
| Averaging the difficulty index across holes or courses | Raw averages are biased by player mix | Defined below as non-additive; always recomputed from its components |

## 4. KPI contract

| # | KPI | Meaning | Formula | Unit | Aggregation | Time basis | Eligibility | Null / zero rules | Additive? |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **Avg strokes over par** (raw) | How players actually score on a hole | `SUM(strokes − par) / COUNT(score_id)` | strokes per hole | ratio of sums | `round_date` in the selected period | all scores | 0 scores → **NULL** (shown as "No rounds"), never 0 | **No**. It is a ratio, so it's recomputed for each filter context. |
| 2 | **Hole Difficulty Index** (skill-adjusted) | How hard a hole plays regardless of who plays it | `(Avg over par[Beginner] + [Intermediate] + [Advanced]) / 3` | strokes over par per hole | mean of three level averages | same | **every level has ≥ 30 scores** on the hole in the period | Any level below 30 → **NULL** ("Insufficient data") | **No**. Can't be summed or averaged across holes by score count. |
| 3 | **Course Difficulty** | How hard a course plays overall | `AVG(Difficulty Index)` over the course's 8 holes, weighted equally per **hole** | strokes over par per hole | mean of hole indices | same | all 8 holes rated | Any hole NULL → NULL | **No** |
| 4 | **Course Fit** (+ Off-tier holes) | Does the course meet its design target? | Fits = course difficulty within `[target_min, target_max)` **AND** no hole 2 tiers away **AND** off-tier holes ≤ `max_off_tier_holes` (2) | yes/no; off-tier = count of holes | rule check per course | same | KPI 3 not NULL | NULL if KPI 3 is NULL | Off-tier count can be **summed across courses**. Fit (yes/no) can only be counted ("2 of 3 courses fit"). |
| 5 | **Changes Needed** | Minimum number of holes to remodel so the course fits | Greedy rule: (a) holes 2 tiers away, (b) off-tier holes beyond 2, furthest from target first, (c) more holes furthest in the wrong direction until the course average is in band. A changed hole is assumed to reach `target_value`. | holes | count per course | same | KPI 4 available | NULL if KPI 4 is NULL; 0 if the course already fits | **Yes, across courses** (holes don't overlap). The course is the ranking unit for the decision. |

**Tier bands** (from `dim_course`): Easy `[0, 1.2)` · Medium `[1.2, 1.9)` · Hard `[1.9, ∞)`.
**Tier gap** = tier(hole) − tier(course target), on the scale Easy = 0, Medium = 1, Hard = 2.

**Supporting measures** for the diagnostic and detail views (all ratios, all non-additive): putts per hole, penalty-stroke rate (`SUM(penalty_strokes) / COUNT(*)`), sand shots per hole, green-in-regulation % (`AVG(gir)`), and fairway-hit % (par 4/5 only: rows where `fairway_hit IS NULL` are excluded from both numerator and denominator).

**Filter behaviour:**
- A *date* filter recomputes everything. Short periods may push levels below 30 scores, and the index then shows "Insufficient data" instead of a misleading number.
- A *level* filter turns KPI 2 into that level's average. The app labels it "Beginner view", not "Difficulty Index".
- A *player* filter is not valid for KPIs 2–5, so it's disabled on those visuals.

## 5. Proof that the KPIs survive the joins (`python build_model.py`)
- `v_score` has 18,656 rows, the same as the fact table. Total strokes are 102,631 in the fact table, in `v_score`, and summed by course.
- `v_hole_features` has exactly 24 rows, and its bunker counts add up to the 63 rows in `dim_sand_trap`.
- The Difficulty Index from SQL matches an independent pandas calculation for all 24 holes (max difference 2e-16). Course Difficulty matches exactly.
- Results: **Meadow** 1.06, does not fit, **1 change** (E04). **Ridge** 1.54, fits, 0 changes. **Canyon** 1.83, does not fit, **3 changes** (H02, H05, H08).
