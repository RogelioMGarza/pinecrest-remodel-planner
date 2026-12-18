"""One-off: POST data/*.csv into the temporary public.golf_stage_* tables via the Supabase REST API.
Needs env vars SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (the public client key, not a secret)."""
import os
import urllib.request
from pathlib import Path

URL, KEY = os.environ["SUPABASE_URL"], os.environ["SUPABASE_PUBLISHABLE_KEY"]
DATA = Path(__file__).resolve().parent.parent / "data"
CHUNK = 4000

for p in sorted(DATA.glob("*.csv")):
    if p.stem == "kpi_course_fit":
        continue
    header, *rows = p.read_text(encoding="utf-8").splitlines()
    for i in range(0, len(rows), CHUNK):
        body = "\n".join([header, *rows[i:i + CHUNK]]).encode()
        req = urllib.request.Request(
            f"{URL}/rest/v1/golf_stage_{p.stem}", data=body, method="POST",
            headers={"apikey": KEY, "Authorization": f"Bearer {KEY}", "Content-Type": "text/csv",
                     "Prefer": "return=minimal"})
        with urllib.request.urlopen(req) as r:
            assert r.status in (200, 201, 204), r.status
    print(f"{p.stem:20s} {len(rows):>7,} rows sent")
