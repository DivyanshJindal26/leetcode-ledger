# LC Ledger

Tracker for [company-wise LeetCode problems](https://github.com/liquidslr/leetcode-company-wise-problems):
mark problems done, rate how hard they felt (1–5), and stamp whether you solved
them yourself or peeked at the solution. Accounts are email + password (no
verification), so friends can each keep their own progress. Progress lives in
SQLite on the server; Export/Import gives per-user JSON backups.

## Run

Double-click `start.bat`, or:

```
docker compose up -d --build
```

Then open http://localhost:8321. The SQLite database lands in `./data/` on the
host, so it survives rebuilds. To let friends use it, expose port 8321 (LAN,
Tailscale, or a reverse proxy — add HTTPS before putting it on the open
internet, the login has no rate limiting or email verification).

Without Docker: `pip install -r server/requirements.txt`, then
`python server/app.py` (serves on http://127.0.0.1:8321).

## What's inside

- `repo-data/` — clone of the source repo (470 companies, CSVs per recency window)
- `build_data.py` — aggregates all CSVs into `site/data.js` (3257 unique problems,
  each with per-company frequency and most-recent asked window)
- `site/` — the frontend (plain HTML/CSS/JS, no dependencies)
- `server/` — Flask backend: serves the site, accounts, per-user progress API
- `data/` — SQLite database (created on first run, not in the image)

## Update the problem set

```
cd repo-data
git pull
cd ..
docker compose up -d --build
```

(`build_data.py` runs inside the image build.) Progress is keyed by problem
slug, so it survives data updates.

## Notes

- The source repo's "Acceptance Rate" column stores the real rate with two
  extra zeroes (0.00577 for Two Sum's 57.7%); the build scales it back.
- "Freq" is LeetCode's company-frequency score for the selected company; the
  badge next to it (30d/3mo/6mo/6mo+) is the most recent window the problem was
  reported in. With "All companies" selected the column shows how many companies
  ask the problem.
- Rating or stamping a problem automatically marks it done.
