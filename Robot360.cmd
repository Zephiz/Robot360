@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || goto missing
where ffmpeg >nul 2>nul || goto missing
where ffprobe >nul 2>nul || goto missing
if not "%~1"=="" (
  node app.mjs connect "%~1"
  if errorlevel 1 goto failed
)
node app.mjs serve --open
if errorlevel 1 goto failed
exit /b
:failed
pause
exit /b
:missing
echo Install Node 24 or newer and FFmpeg with FFprobe. See README.md.
pause
