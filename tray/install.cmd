@echo off
chcp 65001 >nul
echo Installing the tray icon for the article app...
set "DEST=%LOCALAPPDATA%\ArticleWriterTray"
if not exist "%DEST%" mkdir "%DEST%"
copy /Y "%~dp0ArticleTray.ps1" "%DEST%\" >nul
copy /Y "%~dp0app.ico" "%DEST%\" >nul
copy /Y "%~dp0start-tray.vbs" "%DEST%\" >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem '%DEST%' | Unblock-File"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup')+'\ArticleWriterTray.lnk'); $s.TargetPath='wscript.exe'; $s.Arguments='\"%DEST%\start-tray.vbs\"'; $s.IconLocation='%DEST%\app.ico'; $s.Save()"
wscript.exe "%DEST%\start-tray.vbs"
echo.
echo Done. The icon is now next to the clock, and will start with Windows.
pause
