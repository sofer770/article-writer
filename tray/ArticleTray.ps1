# רכיב מגש (System Tray) לאפליקציית "כתיבת מאמרים"
# - אייקון במגש ליד השעון. לחיצה כפולה פותחת את האפליקציה.
# - בימים א'-ה' בשעה 10:00, אם האפליקציה סגורה, פותח אותה כדי שתכתוב את המאמר.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$AppUrl   = 'https://sofer770.github.io/article-writer/'
$AppTitle = 'כתיבת מאמרים'
$Dir      = Split-Path -Parent $MyInvocation.MyCommand.Path
$StateFile = Join-Path $Dir 'last-open.txt'

# מניעת הפעלה כפולה של הרכיב
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'ArticleWriterTray', [ref]$created)
if (-not $created) { exit }

function Find-Chrome {
  $paths = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")
  foreach ($p in $paths) { if (Test-Path $p) { return $p } }
  return $null
}

# קורא את פרמטרי ההפעלה מקיצור הדרך ש-Chrome יצר בהתקנה (כולל הפרופיל הנכון)
function Get-AppArgs {
  $shell = New-Object -ComObject WScript.Shell
  $places = @([Environment]::GetFolderPath('Desktop'), "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Chrome Apps", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs")
  foreach ($pl in $places) {
    if (-not (Test-Path $pl)) { continue }
    foreach ($f in Get-ChildItem -Path $pl -Filter '*.lnk' -ErrorAction SilentlyContinue) {
      try { $l = $shell.CreateShortcut($f.FullName) } catch { continue }
      if ($l.Arguments -match '--app-id=') {
        if ($f.BaseName -like "*$AppTitle*" -or $l.Arguments -match 'ldndfgjflpdmhlhoffdocfbhdbbebjke') { return $l.Arguments }
      }
    }
  }
  return "--app=$AppUrl"
}

function Test-AppOpen {
  return [bool](Get-Process -Name chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like "*$AppTitle*" })
}

function Open-App {
  $chrome = Find-Chrome
  if (-not $chrome) { Start-Process $AppUrl; return }
  Start-Process -FilePath $chrome -ArgumentList (Get-AppArgs)
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-Object System.Drawing.Icon (Join-Path $Dir 'app.ico')
$tray.Text = $AppTitle
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.RightToLeft = 'Yes'
$miOpen = $menu.Items.Add('פתח את כתיבת מאמרים')
$miOpen.Font = New-Object System.Drawing.Font($miOpen.Font, [System.Drawing.FontStyle]::Bold)
$miOpen.add_Click({ Open-App })
[void]$menu.Items.Add('-')
$miExit = $menu.Items.Add('הסתר את האייקון עד ההפעלה הבאה')
$miExit.add_Click({ $tray.Visible = $false; $timer.Stop(); [System.Windows.Forms.Application]::Exit() })
$tray.ContextMenuStrip = $menu
$tray.add_MouseDoubleClick({ Open-App })
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { Open-App } })

# בדיקה כל דקה: יום א'-ה', אחרי 10:00, פעם אחת ביום
function Check-Schedule {
  $now = Get-Date
  $dow = [int]$now.DayOfWeek   # 0 = ראשון
  if ($dow -gt 4) { return }
  if ($now.Hour -lt 10) { return }
  $today = $now.ToString('yyyy-MM-dd')
  $last = if (Test-Path $StateFile) { (Get-Content $StateFile -Raw).Trim() } else { '' }
  if ($last -eq $today) { return }
  Set-Content -Path $StateFile -Value $today
  if (-not (Test-AppOpen)) { Open-App }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 60000
$timer.add_Tick({ Check-Schedule })
$timer.Start()
Check-Schedule

[System.Windows.Forms.Application]::Run()
$tray.Dispose()
