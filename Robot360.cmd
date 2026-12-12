@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || goto missing
where ffmpeg >nul 2>nul || goto missing
where ffprobe >nul 2>nul || goto missing
node app.mjs serve --open
if errorlevel 1 pause
exit /b
:missing
echo Install Node 24 or newer and FFmpeg with FFprobe. See README.md.
pause
