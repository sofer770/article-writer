@echo off
echo Installing the article app helper...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if errorlevel 1 echo. & echo Something went wrong. Please send a screenshot of this window.
echo.
pause
