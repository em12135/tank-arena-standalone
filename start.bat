@echo off
rem Maze tank arena launcher: serves this folder on http://localhost:8766/ and opens the browser.
rem All the work is done by server.py. Running this again while the server is already up
rem does not start a second one; it only brings you back to the page.
rem Close this window to stop the server.
cd /d "%~dp0"
title tank-arena server

python -c "import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)" >nul 2>nul
if errorlevel 1 goto nopython

python server.py
if errorlevel 1 pause
exit /b

:nopython
echo Python 3 not found. Opening index.html directly instead.
start "" "%~dp0index.html"
