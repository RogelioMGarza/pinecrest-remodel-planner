"""
Builds the semantic model (SQLite file golf_model.sqlite) from data/*.csv + model.sql,
computes 'changes needed' per course, and proves the KPIs survive the joins.

Run:  python build_model.py
"""
import sqlite3
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).parent
DB = ROOT / "golf_model.sqlite"
DB.unlink(missing_ok=True)
con = sqlite3.connect(DB)
csv = {p.stem: pd.read_csv(p) for p in (ROOT / "data").glob("*.csv")}
for name, df in csv.items():
    df.to_sql(name, con, index=False)
con.executescript((ROOT / "model.sql").read_text())
q = lambda sql: pd.read_sql(sql, con)
pd.set_option("display.width", 160)
ok = True


def check(label, cond):
    global ok
    ok &= bool(cond)
    print(f"[{'PASS' if cond else 'FAIL'}] {label}")


# ---------------- Changes needed (procedural KPI, same rules as the contract) ----------------
def changes_needed(course: pd.Series, holes: pd.DataFrame) -> list[str]:
    lo, hi, tgt = course.target_min, course.target_max, course.target_value
    must = set(holes.loc[holes.tier_gap.abs() >= 2, "hole_id"])
    off = holes[(holes.tier_gap.abs() == 1) & ~holes.hole_id.isin(must)]
    off = off.assign(dist=(off.difficulty_index - tgt).abs()).sort_values("dist", ascending=False)
    must |= set(off.hole_id.iloc[int(course.max_off_tier_holes):])
    sim = holes.set_index("hole_id").difficulty_index.copy()
    sim[list(must)] = tgt
    while not (lo <= sim.mean() < hi):
        wrong = (sim - tgt) * (1 if sim.mean() >= hi else -1)
        pick = wrong.drop(list(must)).idxmax()
        must.add(pick)
        sim[pick] = tgt
    return sorted(must)


fit = q("SELECT f.*, c.max_off_tier_holes FROM v_course_fit f JOIN dim_course c USING (course_id)")
hd = q("SELECT * FROM v_hole_difficulty")
fit["changes_needed"] = [len(changes_needed(c, hd[hd.course_id == c.course_id])) for c in fit.itertuples()]
fit["holes_to_change"] = [", ".join(changes_needed(c, hd[hd.course_id == c.course_id])) for c in fit.itertuples()]

print("\nKPI OUTPUT -- v_course_fit (+ changes needed)")
print(fit[["course_name", "target_tier", "course_difficulty", "off_tier_holes", "holes_two_tiers_away",
           "course_fits", "changes_needed", "holes_to_change"]].round(2).to_string(index=False))

# ---------------- Reconciliation: KPIs survive the joins ----------------
print("\nRECONCILIATION")
src = csv["fact_hole_score"]
check(f"v_score rows = fact rows ({len(src):,})", q("SELECT COUNT(*) n FROM v_score").n[0] == len(src))
check(f"SUM(strokes) v_score = fact ({src.strokes.sum():,})", q("SELECT SUM(strokes) s FROM v_score").s[0] == src.strokes.sum())
by_course = q("SELECT course_id, SUM(strokes) s FROM v_score GROUP BY course_id")
check(f"SUM(strokes) by course adds back to total ({by_course.s.sum():,})", by_course.s.sum() == src.strokes.sum())
check("v_hole_features has exactly 1 row per hole (24)", q("SELECT COUNT(*) n, COUNT(DISTINCT hole_id) d FROM v_hole_features").eq(24).all(axis=1)[0])
check("bunker_count in v_hole_features = dim_sand_trap rows (63)", q("SELECT SUM(bunker_count) n FROM v_hole_features").n[0] == len(csv["dim_sand_trap"]))

# independent pandas calculation of the difficulty index
s = src.merge(csv["dim_hole"][["hole_id", "par", "course_id"]], on="hole_id").merge(csv["dim_player"][["player_id", "level"]], on="player_id")
s["over_par"] = s.strokes - s.par
pd_idx = s.groupby(["hole_id", "level"]).over_par.mean().groupby("hole_id").mean()
diff = (hd.set_index("hole_id").difficulty_index - pd_idx).abs().max()
check(f"Difficulty index SQL = pandas for all 24 holes (max diff {diff:.1e})", diff < 1e-9)
pd_course = pd_idx.groupby(s.drop_duplicates("hole_id").set_index("hole_id").course_id).mean()
diff_c = (fit.set_index("course_id").course_difficulty - pd_course).abs().max()
check(f"Course difficulty SQL = pandas (max diff {diff_c:.1e})", diff_c < 1e-9)

# ---------------- Double-counting demonstration (what NOT to do) ----------------
print("\nDOUBLE-COUNTING RISK (anti-pattern, for documentation)")
bad = q("""SELECT SUM(s.strokes) s FROM fact_hole_score s JOIN dim_sand_trap t ON t.hole_id = s.hole_id""").s[0]
print(f"  fact JOIN dim_sand_trap directly : {bad:,} strokes  (x{bad / src.strokes.sum():.2f} inflated)")
bad2 = q("""SELECT SUM(s.strokes) s FROM fact_hole_score s
            LEFT JOIN bridge_hole_lake l ON l.hole_id = s.hole_id
            LEFT JOIN dim_sand_trap t ON t.hole_id = s.hole_id""").s[0]
print(f"  fact JOIN lake bridge + traps    : {bad2:,} strokes")
good = q("SELECT SUM(s.strokes) s FROM fact_hole_score s JOIN v_hole_features f ON f.hole_id = s.hole_id").s[0]
print(f"  fact JOIN v_hole_features        : {good:,} strokes  (correct)")
check("pre-aggregated feature join does not inflate strokes", good == src.strokes.sum())

# raw vs adjusted (why the index is not a simple average)
raw = q("SELECT course_id, AVG(over_par) raw FROM v_score GROUP BY course_id").set_index("course_id")
print("\nRAW avg over par vs SKILL-ADJUSTED course difficulty")
print(raw.join(fit.set_index("course_id")[["course_name", "course_difficulty"]]).round(2).to_string())

fit.to_csv(ROOT / "data" / "kpi_course_fit.csv", index=False)
print("\nALL CHECKS PASSED" if ok else "\nSOME CHECKS FAILED")
