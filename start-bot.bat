@echo off
title PvP bot
cd /d "%~dp0"

rem Don't start a second copy if PvP bot is already running
powershell -NoProfile -Command "if (Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'bot\.js' }) { exit 1 } else { exit 0 }"
if errorlevel 1 (
  echo PvP bot is already running in another window.
  timeout /t 5 >nul
  exit /b
)

if not exist node_modules (
  echo Installing bot packages, first time only...
  call npm install
)

echo Starting PvP bot - joining the server...
echo (Make sure the server is started. Close this window to stop the bot.)
:loop
node bot.js
echo.
echo Bot disconnected. Reconnecting in 5 seconds... (close this window to stop)
timeout /t 5 /nobreak >nul
goto loop
