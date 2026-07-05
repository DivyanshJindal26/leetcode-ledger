# Stage 1: aggregate the company CSVs into site/data.js
FROM python:3.12-slim AS build
WORKDIR /app
COPY build_data.py .
COPY repo-data/ repo-data/
COPY site/ site/
RUN python build_data.py

# Stage 2: Flask backend serves the site, accounts, and progress API
FROM python:3.12-slim
WORKDIR /app
COPY server/requirements.txt server/requirements.txt
RUN pip install --no-cache-dir -r server/requirements.txt
COPY server/ server/
COPY --from=build /app/site/ site/
ENV DB_PATH=/data/ledger.db
EXPOSE 8000
CMD ["gunicorn", "-b", "0.0.0.0:8000", "-w", "2", "--chdir", "server", "app:app"]
