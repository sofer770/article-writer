# רכיב מגש (System Tray) לאפליקציית "כתיבת מאמרים"
# - אייקון במגש ליד השעון. לחיצה פותחת את האפליקציה.
# - עם -Open: פותח את האפליקציה פעם אחת ויוצא. כך מפעילה אותו המשימה המתוזמנת של Windows
#   (ימים א'-ה' בשעה 10:00, ואם המחשב היה כבוי או רדום, מיד כשהוא נדלק).
param([switch]$Open)

$AppUrl     = 'https://sofer770.github.io/article-writer/'
$ManifestId = 'https://sofer770.github.io/article-writer/'
$AppTitle   = 'כתיבת מאמרים'
$Dir        = Split-Path -Parent $MyInvocation.MyCommand.Path
$LogFile    = Join-Path $Dir 'log.txt'

function Write-Log($msg) {
  try {
    if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 200KB) { Remove-Item $LogFile -Force }
    Add-Content -Path $LogFile -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding UTF8
  } catch {}
}

function Find-Chrome {
  $paths = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")
  foreach ($p in $paths) { if (Test-Path $p) { return $p } }
  return $null
}

# מזהה האפליקציה ב-Chrome מחושב מה-id שבמניפסט (SHA-256, 32 תווים a-p).
# כך לא תלויים בקיצורי דרך ישנים שאולי מצביעים על התקנה קודמת.
function Get-AppId {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($ManifestId))
  $id = ''
  for ($i = 0; $i -lt 16; $i++) {
    $id += [char](97 + ($bytes[$i] -shr 4))
    $id += [char](97 + ($bytes[$i] -band 15))
  }
  return $id
}

# מוצא באיזה פרופיל של Chrome האפליקציה מותקנת
function Get-AppProfile($appId) {
  $root = "$env:LOCALAPPDATA\Google\Chrome\User Data"
  if (-not (Test-Path $root)) { return $null }
  foreach ($p in Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue) {
    $wa = Join-Path $p.FullName 'Web Applications'
    if ((Test-Path (Join-Path $wa "Manifest Resources\$appId")) -or (Test-Path (Join-Path $wa "_crx_$appId"))) { return $p.Name }
  }
  return $null
}

# קיצורי הדרך ש-Chrome יוצר לאפליקציות מותקנות (תפריט התחל ושולחן העבודה)
function Get-AppShortcuts {
  $shell = New-Object -ComObject WScript.Shell
  $places = @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Chrome Apps", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", [Environment]::GetFolderPath('Desktop'))
  $out = @()
  foreach ($pl in $places) {
    if (-not (Test-Path $pl)) { continue }
    foreach ($f in Get-ChildItem -Path $pl -Filter '*.lnk' -ErrorAction SilentlyContinue) {
      try { $l = $shell.CreateShortcut($f.FullName) } catch { continue }
      if ($l.Arguments -match '--app-id=([a-p]{32})') {
        $out += [pscustomobject]@{ Name = $f.BaseName; Args = $l.Arguments; Id = $Matches[1]; Time = $f.LastWriteTime }
      }
    }
  }
  return $out
}

function Get-AppArgs {
  $appId = Get-AppId
  $prof = Get-AppProfile $appId
  if ($prof) { return "--profile-directory=""$prof"" --app-id=$appId" }
  $links = @(Get-AppShortcuts)
  $hit = $links | Where-Object { $_.Id -eq $appId } | Select-Object -First 1
  if (-not $hit) { $hit = $links | Where-Object { $_.Name -like "*$AppTitle*" } | Sort-Object Time -Descending | Select-Object -First 1 }
  if ($hit) { return $hit.Args }
  # לא נמצאה אפליקציה מותקנת: רושם מה כן נמצא, כדי שנוכל לבדוק
  Write-Log ("not found. id=$appId shortcuts: " + (($links | ForEach-Object { "[$($_.Name) | $($_.Args)]" }) -join ' '))
  $root = "$env:LOCALAPPDATA\Google\Chrome\User Data"
  foreach ($p in Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue) {
    $mr = Join-Path $p.FullName 'Web Applications\Manifest Resources'
    if (Test-Path $mr) { Write-Log ("profile $($p.Name) apps: " + ((Get-ChildItem $mr -Directory | ForEach-Object Name) -join ' ')) }
  }
  # פותח את האתר בחלון אפליקציה. הכתיבה עובדת גם כך.
  return "--app=$AppUrl"
}

function Open-App($why) {
  try {
    $chrome = Find-Chrome
    if (-not $chrome) { Write-Log "$why : Chrome not found, opening in default browser"; Start-Process $AppUrl; return }
    $a = Get-AppArgs
    Write-Log "$why : $chrome $a"
    Start-Process -FilePath $chrome -ArgumentList $a
  } catch { Write-Log "$why : ERROR $($_.Exception.Message)" }
}

if ($Open) { Open-App 'scheduled'; exit }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# מניעת הפעלה כפולה של האייקון
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'ArticleWriterTray', [ref]$created)
if (-not $created) { exit }

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-Object System.Drawing.Icon (Join-Path $Dir 'app.ico')
$tray.Text = $AppTitle
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.RightToLeft = 'Yes'
$miOpen = $menu.Items.Add('פתח את כתיבת מאמרים')
$miOpen.Font = New-Object System.Drawing.Font($miOpen.Font, [System.Drawing.FontStyle]::Bold)
$miOpen.add_Click({ Open-App 'menu' })
[void]$menu.Items.Add('-')
$miExit = $menu.Items.Add('הסתר את האייקון עד ההפעלה הבאה')
$miExit.add_Click({ $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { Open-App 'click' } })

[System.Windows.Forms.Application]::Run()
$tray.Dispose()
