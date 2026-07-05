"""Aggregate company-wise CSVs from repo-data/ into site/data.js.

Output shape:
  window.LC_DATA = {
    companies: ["Amazon", ...],                     # index -> name
    problems: [
      {
        s: "two-sum",            # slug (unique id)
        t: "Two Sum",            # title
        d: 0,                    # difficulty: 0 easy, 1 medium, 2 hard
        a: 57.7,                 # acceptance rate in percent, or null
        p: ["Array", ...],       # topics
        c: {"12": [4, 83.2]}     # companyIdx -> [minTimeframe, maxFrequency]
      }, ...
    ]
  }
Timeframe codes: 0=30d, 1=3mo, 2=6mo, 3=>6mo, 4=all (min = most recent window seen).
"""
import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).parent
REPO = ROOT / "repo-data"
OUT = ROOT / "site" / "data.js"

TIMEFRAMES = {
    "1. Thirty Days.csv": 0,
    "2. Three Months.csv": 1,
    "3. Six Months.csv": 2,
    "4. More Than Six Months.csv": 3,
    "5. All.csv": 4,
}
DIFF = {"EASY": 0, "MEDIUM": 1, "HARD": 2}

companies = sorted(
    d.name for d in REPO.iterdir() if d.is_dir() and not d.name.startswith(".")
)
company_idx = {name: i for i, name in enumerate(companies)}

problems = {}  # slug -> record

for comp in companies:
    ci = str(company_idx[comp])
    for csv_name, tf in TIMEFRAMES.items():
        path = REPO / comp / csv_name
        if not path.exists():
            continue
        with open(path, encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                link = (row.get("Link") or "").strip().rstrip("/")
                m = re.search(r"/problems/([^/]+)", link)
                if not m:
                    continue
                slug = m.group(1)
                rec = problems.get(slug)
                if rec is None:
                    try:
                        # source column is the real rate with 2 extra zeroes
                        # (0.00576889 -> 57.7%), so scale straight to percent
                        acc = round(float(row.get("Acceptance Rate") or "") * 10000, 1)
                    except ValueError:
                        acc = None
                    topics = [
                        t.strip() for t in (row.get("Topics") or "").split(",") if t.strip()
                    ]
                    rec = problems[slug] = {
                        "s": slug,
                        "t": (row.get("Title") or slug).strip(),
                        "d": DIFF.get((row.get("Difficulty") or "").strip().upper(), 1),
                        "a": acc,
                        "p": topics,
                        "c": {},
                    }
                try:
                    freq = float(row.get("Frequency") or 0)
                except ValueError:
                    freq = 0.0
                cur = rec["c"].get(ci)
                if cur is None:
                    rec["c"][ci] = [tf, round(freq, 1)]
                else:
                    cur[0] = min(cur[0], tf)
                    cur[1] = max(cur[1], round(freq, 1))

plist = sorted(problems.values(), key=lambda r: r["t"].lower())
data = {"companies": companies, "problems": plist}

OUT.parent.mkdir(exist_ok=True)
with open(OUT, "w", encoding="utf-8") as f:
    f.write("window.LC_DATA = ")
    json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    f.write(";\n")

print(f"companies: {len(companies)}")
print(f"unique problems: {len(plist)}")
print(f"data.js size: {OUT.stat().st_size / 1024:.0f} KB")
