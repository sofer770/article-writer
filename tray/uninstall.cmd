@echo off
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*ArticleTray.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
powershell -NoProfile -Command "Unregister-ScheduledTask -TaskName 'ArticleWriter - open at 10' -Confirm:$false -ErrorAction SilentlyContinue"
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ArticleWriterTray.lnk" >nul 2>&1
rmdir /S /Q "%LOCALAPPDATA%\ArticleWriterTray" >nul 2>&1
echo The tray icon and the 10:00 task were removed.
pause
