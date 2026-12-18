"""
Validation + KPI reference for the SYNTHETIC Pinecrest Golf Park dataset.
Checks keys, grains and internal consistency, then computes the KPIs the app must reproduce.

Run:  python validate_data.py
"""
from pathlib import Path

import pandas as pd

D = Path(__file__).parent / "data"
t = {p.stem: pd.read_csv(p) for p in D.glob("*.csv")}
ok = True


def check(name, cond):
    global ok
    ok &= bool(cond)
    print(f"[{'PASS' if cond else 'FAIL'}] {name}")


# ---------- primary keys unique ----------
PK = {"dim_course": "course_id", "dim_hole": "hole_id", "dim_player": "player_id", "dim_lake": "lake_id",
      "dim_river": "river_id", "dim_sand_trap": "trap_id", "dim_date": "date", "fact_round": "round_id",
      "fact_hole_score": "score_id"}
for tbl, k in PK.items():
    check(f"PK unique {tbl}.{k}", t[tbl][k].is_unique and t[tbl][k].notna().all())
check("PK unique bridge_hole_lake (hole_id, lake_id)", not t["bridge_hole_lake"].duplicated(["hole_id", "lake_id"]).any())
check("PK unique bridge_hole_river (hole_id, river_id)", not t["bridge_hole_river"].duplicated(["hole_id", "river_id"]).any())
check("Grain fact_hole_score = one row per (round_id, hole_id)", not t["fact_hole_score"].duplicated(["round_id", "hole_id"]).any())

# ---------- foreign keys ----------
FK = [("dim_hole", "course_id", "dim_course"), ("dim_sand_trap", "hole_id", "dim_hole"),
      ("bridge_hole_lake", "hole_id", "dim_hole"), ("bridge_hole_lake", "lake_id", "dim_lake"),
      ("bridge_hole_river", "hole_id", "dim_hole"), ("bridge_hole_river", "river_id", "dim_river"),
      ("fact_round", "player_id", "dim_player"), ("fact_round", "course_id", "dim_course"),
      ("fact_round", "round_date", "dim_date"), ("fact_hole_score", "round_id", "fact_round"),
      ("fact_hole_score", "player_id", "dim_player"), ("fact_hole_score", "hole_id", "dim_hole")]
for child, col, parent in FK:
    pk = PK[parent]
    check(f"FK {child}.{col} -> {parent}.{pk}", t[child][col].isin(t[parent][pk]).all())

# ---------- consistency ----------
s = t["fact_hole_score"].merge(t["fact_round"][["round_id", "player_id", "course_id", "round_date"]],
                               on="round_id", suffixes=("", "_r"))
s = s.merge(t["dim_hole"][["hole_id", "course_id", "par"]], on="hole_id", suffixes=("", "_h"))
s = s.merge(t["dim_player"][["player_id", "level"]], on="player_id")
check("score.player_id matches its round's player", (s.player_id == s.player_id_r).all())
check("hole belongs to the course of its round", (s.course_id == s.course_id_h).all())
check("every round has exactly 8 hole scores", (t["fact_hole_score"].groupby("round_id").size() == 8).all())
check("strokes >= putts + penalties + sand + 1", (s.strokes >= s.putts + s.penalty_strokes + s.sand_shots + 1).all())
check("fairway_hit is null exactly on par 3s", (s.fairway_hit.isna() == (s.par == 3)).all())
check("each course has 8 holes", (t["dim_hole"].groupby("course_id").size() == 8).all())

# ---------- reconciliation: KPI survives the joins ----------
raw_total = t["fact_hole_score"].strokes.sum()
joined_total = s.strokes.sum()
by_course_total = s.groupby("course_id").strokes.sum().sum()
check(f"Total strokes reconcile: fact={raw_total:,} joined={joined_total:,} sum-by-course={by_course_total:,}",
      raw_total == joined_total == by_course_total)
check(f"Row count survives joins: {len(t['fact_hole_score']):,} = {len(s):,}", len(t["fact_hole_score"]) == len(s))

# ---------- KPIs ----------
s["over_par"] = s.strokes - s.par
TIERS = t["dim_course"].set_index("course_id")[["target_tier", "target_min", "target_max", "target_value", "course_name"]]
ORDER = {"Easy": 0, "Medium": 1, "Hard": 2}


BANDS = t["dim_course"].set_index("target_tier")[["target_min", "target_max"]]


def tier(x):
    return next(k for k, (lo, hi) in BANDS.iterrows() if lo <= x < hi)


lvl = s.pivot_table(index="hole_id", columns="level", values="over_par", aggfunc="mean")
hole = lvl.copy()
hole["raw_avg_over_par"] = s.groupby("hole_id").over_par.mean()
hole["difficulty_index"] = lvl[["Beginner", "Intermediate", "Advanced"]].mean(axis=1)  # skill-adjusted
hole["tier"] = hole.difficulty_index.map(tier)
hole = hole.join(t["dim_hole"].set_index("hole_id")[["course_id"]]).join(TIERS, on="course_id")
hole["tier_gap"] = hole.tier.map(ORDER) - hole.target_tier.map(ORDER)
hole["rounds"] = s.groupby("hole_id").round_id.nunique()

pd.set_option("display.width", 160)
print("\nHOLE DIFFICULTY (skill-adjusted = mean of the 3 level averages, strokes over par)")
print(hole[["course_name", "Beginner", "Intermediate", "Advanced", "raw_avg_over_par", "difficulty_index",
            "tier", "target_tier", "tier_gap", "rounds"]].round(2).to_string())

print("\nCOURSE FIT")
for cid, g in hole.groupby("course_id"):
    tgt, lo, hi, mid = TIERS.loc[cid, ["target_tier", "target_min", "target_max", "target_value"]]
    must = set(g.index[g.tier_gap.abs() > 1])                       # rule 2: never 2 tiers away
    off = g[(g.tier_gap.abs() == 1) & ~g.index.isin(must)]
    extra = off.reindex(off.difficulty_index.sub(mid).abs().sort_values(ascending=False).index)
    must |= set(extra.index[2:])                                    # rule 2: max 2 off-tier holes
    sim = g.difficulty_index.copy()
    sim[list(must)] = mid
    while not (lo <= sim.mean() < hi):                              # rule 1: course average in band
        wrong = (sim - mid) * (1 if sim.mean() >= hi else -1)
        pick = wrong.drop(list(must)).idxmax()
        must.add(pick)
        sim[pick] = mid
    avg = g.difficulty_index.mean()
    fits_now = (lo <= avg < hi) and not (g.tier_gap.abs() > 1).any() and (g.tier_gap != 0).sum() <= 2
    print(f"  {TIERS.loc[cid, 'course_name']:7s} target={tgt:6s} avg={avg:.2f} band=[{lo},{hi}) "
          f"off-tier={(g.tier_gap != 0).sum()} fits_now={fits_now} changes_needed={len(must)} -> {sorted(must)}")

print("\nRAW vs SKILL-ADJUSTED course average (player-mix trap)")
print(pd.DataFrame({"raw": s.groupby("course_id").over_par.mean(),
                    "skill_adjusted": hole.groupby("course_id").difficulty_index.mean()}).round(2).to_string())
print("\nLevel mix by course (% of rounds)")
print((pd.crosstab(s.course_id, s.level, normalize="index") * 100).round(0).to_string())
print("\nALL CHECKS PASSED" if ok else "\nSOME CHECKS FAILED")
