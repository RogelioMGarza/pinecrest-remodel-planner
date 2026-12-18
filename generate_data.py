"""
Pinecrest Golf Park -- SYNTHETIC data generator for the course-remodel analytics app.

Everything produced here is synthetic. Players, names, courses, lakes, rivers and
scores are invented. The scoring model is documented in DATA_DICTIONARY.md and
deliberately contains planted patterns so the app's insights can be verified.

Run:  python generate_data.py          (same seed -> identical CSVs every time)
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pandas as pd

SEED = 20261110
rng = np.random.default_rng(SEED)
OUT = Path(__file__).parent / "data"
OUT.mkdir(exist_ok=True)

START, END = pd.Timestamp("2025-11-01"), pd.Timestamp("2026-10-31")

# --------------------------------------------------------------------------
# 1. Courses (3 x 8 holes) -- target difficulty bands (skill-adjusted strokes over par per hole)
# --------------------------------------------------------------------------
TIER_BANDS = {"Easy": (0.0, 1.2), "Medium": (1.2, 1.9), "Hard": (1.9, 99.0)}
TIER_TARGET = {"Easy": 0.8, "Medium": 1.55, "Hard": 2.3}  # value a remodelled hole is designed to
courses = pd.DataFrame(
    [
        ("C1", "Meadow", "Easy"),
        ("C2", "Ridge", "Medium"),
        ("C3", "Canyon", "Hard"),
    ],
    columns=["course_id", "course_name", "target_tier"],
)
courses["target_min"] = courses.target_tier.map(lambda t: TIER_BANDS[t][0])
courses["target_max"] = courses.target_tier.map(lambda t: TIER_BANDS[t][1])
courses["target_value"] = courses.target_tier.map(TIER_TARGET)
courses["max_off_tier_holes"] = 2
courses["holes"] = 8
courses["is_synthetic"] = True

# --------------------------------------------------------------------------
# 2. Lakes & rivers (a lake/river can touch several holes -> bridge tables)
# --------------------------------------------------------------------------
lakes = pd.DataFrame(
    [
        ("L1", "Willow Pond", 2_400, 1.8),
        ("L2", "Heron Lake", 18_500, 4.5),
        ("L3", "Black Lake", 26_000, 6.2),
    ],
    columns=["lake_id", "lake_name", "surface_area_sqm", "max_depth_m"],
)
rivers = pd.DataFrame(
    [
        ("RV1", "Cedar Creek", 1_350, 4.0, "slow"),
        ("RV2", "Stone River", 1_900, 9.5, "fast"),
    ],
    columns=["river_id", "river_name", "total_length_m", "avg_width_m", "flow"],
)

# --------------------------------------------------------------------------
# 3. Holes -- hand-designed so the planted story exists (see DATA_DICTIONARY.md)
#   elevation_change_ft: tee -> green (+ = uphill)
# --------------------------------------------------------------------------
H = [
    # hole_id course no par length elev  green_slope dogleg fairway_w   design note
    ("E01", "C1", 1, 4, 360, -6, 1.5, 5, 42, ""),
    ("E02", "C1", 2, 3, 140, 4, 1.8, 0, 0, ""),
    ("E03", "C1", 3, 4, 350, -10, 1.6, 10, 40, ""),
    ("E04", "C1", 4, 4, 380, 18, 5.5, 15, 34, "PLANTED: severe green slope -> plays Hard for beginners"),
    ("E05", "C1", 5, 5, 480, 2, 1.7, 15, 44, ""),
    ("E06", "C1", 6, 3, 150, -4, 1.5, 0, 0, ""),
    ("E07", "C1", 7, 5, 535, 14, 2.4, 25, 32, "PLANTED: signature hole, Medium but within tolerance"),
    ("E08", "C1", 8, 4, 365, 0, 1.6, 5, 40, ""),
    ("M01", "C2", 1, 4, 395, 14, 2.4, 20, 33, ""),
    ("M02", "C2", 2, 3, 150, -6, 1.6, 0, 0, "Easy hole on Medium course (allowed)"),
    ("M03", "C2", 3, 4, 405, 10, 2.6, 25, 32, ""),
    ("M04", "C2", 4, 5, 520, 18, 2.5, 25, 34, ""),
    ("M05", "C2", 5, 4, 385, 8, 2.4, 20, 33, ""),
    ("M06", "C2", 6, 4, 420, 25, 3.2, 30, 28, "PLANTED: Heron Lake 38% of route -> Hard (allowed)"),
    ("M07", "C2", 7, 3, 170, 12, 2.8, 0, 0, ""),
    ("M08", "C2", 8, 4, 400, 12, 2.5, 20, 33, ""),
    ("H01", "C3", 1, 4, 440, 30, 3.4, 30, 27, ""),
    ("H02", "C3", 2, 4, 355, 2, 1.5, 5, 42, "PLANTED: flat, open -> plays Easy on Hard course"),
    ("H03", "C3", 3, 3, 195, 20, 3.6, 0, 0, ""),
    ("H04", "C3", 4, 5, 560, 35, 3.3, 40, 26, ""),
    ("H05", "C3", 5, 3, 145, -5, 1.4, 0, 0, "PLANTED: short, flat par 3 -> plays Easy on Hard course"),
    ("H06", "C3", 6, 4, 430, 18, 3.6, 30, 28, ""),
    ("H07", "C3", 7, 4, 420, 20, 2.9, 25, 30, ""),
    ("H08", "C3", 8, 5, 490, 0, 1.6, 10, 45, "PLANTED: wide flat par 5 -> plays Easy on Hard course"),
]
holes = pd.DataFrame(
    H,
    columns=["hole_id", "course_id", "hole_number", "par", "length_yd", "elevation_change_ft",
             "green_slope_pct", "dogleg_angle_deg", "fairway_width_yd", "design_note"],
)
holes["fairway_width_yd"] = holes.fairway_width_yd.replace(0, np.nan)  # par 3s have no fairway

hole_lake = pd.DataFrame(
    [
        ("E03", "L1", 6.0), ("E06", "L1", 8.0),
        ("M05", "L2", 12.0), ("M06", "L2", 38.0),
        ("H03", "L3", 22.0), ("H04", "L3", 15.0), ("H06", "L3", 25.0),
    ],
    columns=["hole_id", "lake_id", "route_coverage_pct"],
)
hole_river = pd.DataFrame(
    [
        ("E07", "RV1", 140, False), ("M01", "RV1", 110, True), ("M04", "RV1", 160, False),
        ("H01", "RV2", 180, True), ("H04", "RV2", 260, True), ("H07", "RV2", 150, True),
    ],
    columns=["hole_id", "river_id", "length_in_hole_m", "crosses_fairway"],
)

# Sand traps: (hole, count, mean area sqm)
TRAPS = {
    "E01": (1, 70), "E02": (1, 60), "E03": (1, 70), "E04": (2, 90), "E05": (2, 70),
    "E06": (1, 60), "E07": (3, 110), "E08": (1, 70),
    "M01": (3, 110), "M02": (1, 70), "M03": (3, 120), "M04": (4, 120), "M05": (3, 110),
    "M06": (3, 130), "M07": (3, 110), "M08": (3, 120),
    "H01": (5, 140), "H02": (1, 70), "H03": (5, 150), "H04": (6, 150), "H05": (1, 60),
    "H06": (5, 150), "H07": (4, 140), "H08": (1, 80),
}
trap_rows, n = [], 0
for hid, (cnt, mean_area) in TRAPS.items():
    for k in range(cnt):
        n += 1
        par = int(holes.loc[holes.hole_id == hid, "par"].iloc[0])
        kind = "greenside" if (par == 3 or k % 2 == 0) else "fairway"
        trap_rows.append((
            f"T{n:03d}", hid, kind,
            int(max(30, rng.normal(mean_area, mean_area * 0.15))),
            round(float(rng.uniform(0.4, 1.6 if mean_area > 100 else 0.9)), 1),
        ))
sand_traps = pd.DataFrame(trap_rows, columns=["trap_id", "hole_id", "trap_type", "area_sqm", "lip_height_m"])

# --------------------------------------------------------------------------
# 4. Hole "feature effect" F (strokes over par it adds for an Intermediate player)
# --------------------------------------------------------------------------
PAR_REF = {3: 150, 4: 370, 5: 500}


def feature_parts(h: pd.Series) -> dict:
    lake_pct = hole_lake.loc[hole_lake.hole_id == h.hole_id, "route_coverage_pct"].sum()
    riv = hole_river[hole_river.hole_id == h.hole_id]
    trap_area = sand_traps.loc[sand_traps.hole_id == h.hole_id, "area_sqm"].sum()
    elev = h.elevation_change_ft
    width = 40 if pd.isna(h.fairway_width_yd) else h.fairway_width_yd
    return {
        "length": max(0.0, (h.length_yd - PAR_REF[h.par]) * 0.004),
        "sand": trap_area / 100 * 0.05,
        "water": lake_pct * 0.012 + riv.length_in_hole_m.sum() * 0.0012 + 0.10 * riv.crosses_fairway.sum(),
        "elevation": elev * 0.010 if elev > 0 else -elev * 0.004,
        "green": max(0.0, h.green_slope_pct - 1.5) * 0.20,
        "shape": h.dogleg_angle_deg * 0.005 + max(0, 35 - width) * 0.010,
    }


parts = {r.hole_id: feature_parts(r) for r in holes.itertuples(index=False)}

LEVELS = ["Beginner", "Intermediate", "Advanced"]
BASE = {"Beginner": 1.00, "Intermediate": 0.45, "Advanced": 0.10}   # over par / hole on a featureless hole
MULT = {"Beginner": 1.45, "Intermediate": 1.00, "Advanced": 0.60}   # how much hole features hurt
GREEN_X = {"Beginner": 1.9, "Intermediate": 1.0, "Advanced": 0.7}  # extra sensitivity to green slope
WATER_X = {"Beginner": 1.3, "Intermediate": 1.0, "Advanced": 0.8}
SD = {"Beginner": 1.00, "Intermediate": 0.85, "Advanced": 0.70}


def expected_over(hole_id: str, level: str) -> float:
    p = parts[hole_id]
    f = p["length"] + p["sand"] + p["elevation"] + p["shape"] + p["green"] * GREEN_X[level] + p["water"] * WATER_X[level]
    return BASE[level] + MULT[level] * f


# --------------------------------------------------------------------------
# 5. Players
# --------------------------------------------------------------------------
FIRST = ["Alex", "Sam", "Jordan", "Taylor", "Casey", "Riley", "Morgan", "Jamie", "Avery", "Quinn",
         "Drew", "Reese", "Skyler", "Parker", "Rowan", "Emerson", "Hayden", "Logan", "Sage", "Kai",
         "Mateo", "Lucia", "Diego", "Sofia", "Elena", "Marco", "Nina", "Omar", "Priya", "Ken"]
LAST = ["Rivera", "Chen", "Patel", "Garcia", "Kim", "Nguyen", "Lopez", "Smith", "Brown", "Silva",
        "Costa", "Novak", "Haas", "Ortiz", "Reyes", "Moreau", "Sato", "Ali", "Berg", "Fischer"]
N_PLAYERS = 300
level_arr = rng.choice(LEVELS, size=N_PLAYERS, p=[0.40, 0.35, 0.25])
HCP = {"Beginner": (25, 36), "Intermediate": (13, 24), "Advanced": (0, 12)}
players = pd.DataFrame({
    "player_id": [f"P{i:04d}" for i in range(1, N_PLAYERS + 1)],
    "player_name": [f"{rng.choice(FIRST)} {rng.choice(LAST)}" for _ in range(N_PLAYERS)],
    "age": rng.integers(16, 76, N_PLAYERS),
    "level": level_arr,
})
players["handicap_index"] = [round(float(rng.uniform(*HCP[l])), 1) for l in players.level]
players["member_since"] = [
    (pd.Timestamp("2015-01-01") + pd.Timedelta(days=int(d))).date()
    for d in rng.integers(0, (START - pd.Timestamp("2015-01-01")).days, N_PLAYERS)
]
players["is_synthetic"] = True
# within-level skill offset (per hole), from handicap position inside the level band
hcp_mid = {l: sum(HCP[l]) / 2 for l in LEVELS}
player_offset = {r.player_id: (r.handicap_index - hcp_mid[r.level]) * 0.03 for r in players.itertuples()}

# --------------------------------------------------------------------------
# 6. Rounds (each round = one player plays all 8 holes of one course)
#    Course choice depends on level -> raw averages are biased by player mix (planted trap)
# --------------------------------------------------------------------------
COURSE_P = {"Beginner": [0.60, 0.30, 0.10], "Intermediate": [0.30, 0.45, 0.25], "Advanced": [0.10, 0.35, 0.55]}
month_w = np.array([0.5, 0.4, 0.4, 0.6, 0.9, 1.2, 1.4, 1.5, 1.5, 1.3, 1.0, 0.8])  # Jan..Dec seasonality
all_days = pd.date_range(START, END, freq="D")
day_w = month_w[all_days.month - 1]
day_w = day_w / day_w.sum()

round_rows = []
for p in players.itertuples():
    for _ in range(int(rng.poisson(7)) + 1):
        d = all_days[rng.choice(len(all_days), p=day_w)]
        tee_min = int(rng.integers(0, 21)) * 30 + 6 * 60 + 30  # 06:30..16:30
        temp = 18 + 10 * math.sin((d.dayofyear - 105) / 365 * 2 * math.pi) + rng.normal(0, 3)
        round_rows.append((p.player_id, rng.choice(courses.course_id, p=COURSE_P[p.level]), d.date(),
                           f"{tee_min // 60:02d}:{tee_min % 60:02d}",
                           round(float(rng.gamma(2.2, 4.0)), 1), round(temp, 1)))
rounds = pd.DataFrame(round_rows, columns=["player_id", "course_id", "round_date", "tee_time", "wind_mph", "temp_c"])
rounds = rounds.sort_values(["round_date", "tee_time", "player_id"]).reset_index(drop=True)
rounds.insert(0, "round_id", [f"R{i:05d}" for i in range(1, len(rounds) + 1)])

# --------------------------------------------------------------------------
# 7. Hole scores (fact) -- grain: one player x one round x one hole
# --------------------------------------------------------------------------
lvl_of = players.set_index("player_id").level.to_dict()
holes_by_course = {c: holes[holes.course_id == c] for c in courses.course_id}
lake_pct_of = hole_lake.groupby("hole_id").route_coverage_pct.sum().to_dict()
river_cross_of = hole_river.groupby("hole_id").crosses_fairway.sum().to_dict()
trap_area_of = sand_traps.groupby("hole_id").area_sqm.sum().to_dict()

score_rows = []
for r in rounds.itertuples():
    lvl = lvl_of[r.player_id]
    for h in holes_by_course[r.course_id].itertuples():
        mu = expected_over(h.hole_id, lvl) + player_offset[r.player_id] + r.wind_mph * 0.012 * MULT[lvl]
        lo = -2 if h.par == 5 else -1
        over = int(np.clip(round(rng.normal(mu, SD[lvl])), lo, 5))
        strokes = h.par + over

        putt_mu = {"Beginner": 2.15, "Intermediate": 1.85, "Advanced": 1.65}[lvl] + \
            max(0.0, h.green_slope_pct - 1.5) * 0.12 * GREEN_X[lvl]
        putts = int(np.clip(round(rng.normal(putt_mu, 0.55)), 1, 4))

        p_water = min(0.9, lake_pct_of.get(h.hole_id, 0) / 100 * 0.6 * WATER_X[lvl]
                      + river_cross_of.get(h.hole_id, 0) * 0.12 * WATER_X[lvl])
        penalties = int(rng.binomial(2, p_water / 2)) if p_water > 0 else 0

        p_sand = 1 - math.exp(-trap_area_of.get(h.hole_id, 0) / 900 * MULT[lvl])
        sand_shots = int(rng.binomial(2, p_sand / 2))

        # consistency: strokes = full shots (incl. sand) + putts + penalties, at least 1 full shot
        min_strokes = putts + penalties + sand_shots + 1
        if strokes < min_strokes:
            sand_shots = max(0, sand_shots - (min_strokes - strokes))
            min_strokes = putts + penalties + sand_shots + 1
            if strokes < min_strokes:
                putts = max(1, putts - (min_strokes - strokes))
                min_strokes = putts + penalties + sand_shots + 1
            strokes = max(strokes, min_strokes)

        gir = (strokes - putts) <= h.par - 2
        fairway_hit = None if h.par == 3 else bool(rng.random() < max(0.15, 0.75 - 0.25 * (MULT[lvl] - 0.6)
                                                                       - (0 if pd.isna(h.fairway_width_yd) else max(0, 38 - h.fairway_width_yd) * 0.02)))
        score_rows.append((r.round_id, r.player_id, h.hole_id, strokes, putts, penalties, sand_shots,
                           fairway_hit, gir))

scores = pd.DataFrame(score_rows, columns=["round_id", "player_id", "hole_id", "strokes", "putts",
                                           "penalty_strokes", "sand_shots", "fairway_hit", "green_in_regulation"])
scores.insert(0, "score_id", [f"S{i:06d}" for i in range(1, len(scores) + 1)])

# --------------------------------------------------------------------------
# 8. Date dimension
# --------------------------------------------------------------------------
dates = pd.DataFrame({"date": all_days})
dates["date_key"] = dates.date.dt.strftime("%Y%m%d").astype(int)
dates["year"], dates["month"] = dates.date.dt.year, dates.date.dt.month
dates["month_name"] = dates.date.dt.strftime("%b")
dates["quarter"] = "Q" + dates.date.dt.quarter.astype(str)
dates["weekday"] = dates.date.dt.day_name()
dates["is_weekend"] = dates.date.dt.dayofweek >= 5
dates["season"] = dates.month.map(lambda m: {12: "Winter", 1: "Winter", 2: "Winter", 3: "Spring", 4: "Spring",
                                             5: "Spring", 6: "Summer", 7: "Summer", 8: "Summer"}.get(m, "Autumn"))
dates["date"] = dates.date.dt.date

# --------------------------------------------------------------------------
# 9. Write
# --------------------------------------------------------------------------
tables = {
    "dim_course": courses, "dim_hole": holes, "dim_player": players, "dim_lake": lakes,
    "dim_river": rivers, "dim_sand_trap": sand_traps, "bridge_hole_lake": hole_lake,
    "bridge_hole_river": hole_river, "dim_date": dates, "fact_round": rounds, "fact_hole_score": scores,
}
for name, df in tables.items():
    df.to_csv(OUT / f"{name}.csv", index=False)
    print(f"{name:20s} {len(df):>7,} rows")
