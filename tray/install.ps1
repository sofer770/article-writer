# Installs the tray icon and the Windows scheduled task that opens the article app
$ErrorActionPreference = 'Stop'
$src  = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:LOCALAPPDATA 'ArticleWriterTray'
New-Item -ItemType Directory -Force -Path $dest | Out-Null

# stop an older tray icon that is still running
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*ArticleTray.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

foreach ($f in 'ArticleTray.ps1','app.ico','start-tray.vbs','open-app.vbs') { Copy-Item (Join-Path $src $f) $dest -Force }
Get-ChildItem $dest | Unblock-File

# tray icon at Windows sign-in
$sh = New-Object -ComObject WScript.Shell
$lnk = $sh.CreateShortcut([Environment]::GetFolderPath('Startup') + '\ArticleWriterTray.lnk')
$lnk.TargetPath = 'wscript.exe'
$lnk.Arguments = '"' + (Join-Path $dest 'start-tray.vbs') + '"'
$lnk.IconLocation = (Join-Path $dest 'app.ico')
$lnk.Save()

# Sun-Thu 10:00. If the PC was off or asleep, runs as soon as it is back. Wakes the PC if allowed.
$action   = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + (Join-Path $dest 'open-app.vbs') + '"')
$trigger  = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday,Monday,Tuesday,Wednesday,Thursday -At '10:00'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName 'ArticleWriter - open at 10' -Action $action -Trigger $trigger -Settings $settings -Description 'Opens the article writing app so it writes the daily article' -Force | Out-Null

Start-Process wscript.exe -ArgumentList ('"' + (Join-Path $dest 'start-tray.vbs') + '"')
Write-Host ''
Write-Host 'Done.'
Write-Host ' - Tray icon is next to the clock and starts with Windows.'
Write-Host ' - Scheduled task "ArticleWriter - open at 10" opens the app Sun-Thu at 10:00'
Write-Host '   (or right after the computer turns on, if it was off at 10:00).'
