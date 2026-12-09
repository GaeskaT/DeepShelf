@echo off
setlocal
cd /d "%~dp0"
set PORT=4317

rem Already running? Just bring up the page.
curl -s -o nul --max-time 1 http://127.0.0.1:%PORT%/ >nul 2>&1
if not errorlevel 1 (
  if not defined DS_NOBROWSER start "" http://127.0.0.1:%PORT%
  exit /b 0
)

rem Start the server in its own minimized console, then wait for it to answer.
start "DeepShelf" /min cmd /c "node server.mjs"
ping -n 3 127.0.0.1 >nul
curl -s -o nul --max-time 1 http://127.0.0.1:%PORT%/ >nul 2>&1
if errorlevel 1 ping -n 4 127.0.0.1 >nul

if not defined DS_NOBROWSER start "" http://127.0.0.1:%PORT%
exit /b 0
