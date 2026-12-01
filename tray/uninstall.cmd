@echo off
taskkill /F /FI "WINDOWTITLE eq ArticleWriterTray*" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*ArticleTray.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ArticleWriterTray.lnk" >nul 2>&1
rmdir /S /Q "%LOCALAPPDATA%\ArticleWriterTray" >nul 2>&1
echo The tray icon was removed.
pause
