@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist config.json (
  echo config.json not found. Copying config.example.json ...
  copy config.example.json config.json >nul
  echo Please edit config.json and fill in your apiKey, then run again.
  pause
  exit /b 1
)
echo Starting OCS AI answerer (local) ...
node server.mjs
echo.
echo Server stopped. Press any key to close.
pause >nul