@echo off
rem LC Ledger — build/run the Docker container and open the tracker
cd /d "%~dp0"
docker compose up -d --build
start "" http://localhost:8321
