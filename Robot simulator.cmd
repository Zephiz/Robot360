@echo off
cd /d "%~dp0"
title Pretend robot
where docker >nul 2>nul
if errorlevel 1 (
  echo The pretend robot needs Docker Desktop, a free program that runs small pretend computers.
  echo Install it from the page that opens now, restart the PC, open Docker Desktop once and start this again.
  start "" https://www.docker.com/products/docker-desktop/
  pause
  exit /b 1
)
node tools/robot-sim/sim.mjs %*
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
