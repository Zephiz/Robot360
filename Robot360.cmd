@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || goto missing
where ffmpeg >nul 2>nul || goto missing
where ffprobe >nul 2>nul || goto missing
if not "%~1"=="" (
  node app.mjs workspace "%~1"
  if errorlevel 1 goto failed
)
set R360_LAUNCHER=1
node app.mjs serve --open
:again
if %errorlevel%==75 (
  node app.mjs serve
  goto again
)
if errorlevel 1 goto failed
exit /b
:failed
pause
exit /b
:missing
echo Install Node.js 22 LTS (22.5+) or newer and FFmpeg with FFprobe. See README.md.
pause
