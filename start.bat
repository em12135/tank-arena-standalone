@echo off
rem Maze tank arena launcher: serves this folder on localhost and opens the browser.
rem Close the "tank-arena server" window to stop the server.
cd /d "%~dp0"
set PORT=8766

where python >nul 2>nul
if errorlevel 1 (
  echo Python not found. Opening index.html directly instead.
  start "" "%~dp0index.html"
  exit /b
)

start "tank-arena server" python -m http.server %PORT% --bind 127.0.0.1
timeout /t 1 /nobreak >nul
start "" http://localhost:%PORT%/
