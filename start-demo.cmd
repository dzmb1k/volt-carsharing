@echo off
cd /d "%~dp0"
docker compose -p gorod-drive build gateway
if not errorlevel 1 docker compose -p gorod-drive up -d --no-build --wait
if errorlevel 1 (
  pause
  exit /b 1
)
if not defined APP_PORT set "APP_PORT=8080"
start "" "http://localhost:%APP_PORT%/"
