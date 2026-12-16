@echo off
cd /d "%~dp0"
echo Robot360 Field - practice only. Leave this window open. Press Ctrl+C to quit.
node field/run.mjs --practice --open
if errorlevel 1 pause
