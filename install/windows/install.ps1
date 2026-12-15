# WhynotFree: one-click installer for Windows 10/11.
#   Double-click WhynotFree-Setup.cmd, or in PowerShell:
#     powershell -ExecutionPolicy Bypass -File install\windows\install.ps1 [-DryRun] [-NoLaunch]
#     powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/zettuzz/whynotfree/main/install/windows/install.ps1 | iex"
# What it does: checks and installs what is missing (via winget): Node 22+, ffmpeg, Google Chrome, Git → clones/updates the code into
#   %LOCALAPPDATA%\WhynotFree\app → npm install → "WhynotFree" shortcut on the Desktop + Start Menu → opens the app.
# Safe to re-run: what exists is skipped, an already cloned repo is only updated.
# -Ref: tag/commit/branch to install. Default: the latest release tag (v*) on GitHub; if the repo has no tag yet,
#   the default branch (main) is used and a warning is printed. Pinning a tag means the app does not report new versions (reinstall to move to a new tag).
# -DryRun: only check and print what would be done, installs nothing, downloads nothing, creates nothing (except the log file).
# Log: %LOCALAPPDATA%\WhynotFree\install.log
# This file must be saved as UTF-8 with BOM (Windows PowerShell 5.1 only reads non-ASCII text correctly then).
param(
  [switch]$DryRun,
  [switch]$NoLaunch,
  [switch]$NoShortcut,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'WhynotFree\app'),
  [string]$Repo = 'https://github.com/zettuzz/whynotfree.git',
  [string]$Ref = ''
)

# when run via `irm | iex` these variables live in the user's session: remember to restore them at the end
$savedEAP = $ErrorActionPreference; $savedPP = $ProgressPreference; $savedOE = $OutputEncoding
$savedCOE = $null; try { $savedCOE = [Console]::OutputEncoding } catch { }
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [Console]::OutputEncoding = $utf8
  $OutputEncoding = $utf8
} catch { }

$BaseDir = Join-Path $env:LOCALAPPDATA 'WhynotFree'
$LogFile = Join-Path $BaseDir 'install.log'
$script:Failed = 0
$script:Warned = 0
$MIN_NODE = 22
$MIN_FREE_GB = 3

New-Item -ItemType Directory -Force -Path $BaseDir | Out-Null

function Write-Log([string]$line) {
  try { Add-Content -LiteralPath $LogFile -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $line) -Encoding UTF8 } catch { }
}
function Say([string]$kind, [string]$msg, [string]$hint = '') {
  switch ($kind) {
    'ok'   { Write-Host ('  ✓ ' + $msg) -ForegroundColor Green }
    'fail' { Write-Host ('  ✗ ' + $msg) -ForegroundColor Red; $script:Failed++ }
    'warn' { Write-Host ('  ! ' + $msg) -ForegroundColor Yellow; $script:Warned++ }
    'plan' { Write-Host ('  → ' + $msg) -ForegroundColor Cyan }
    'head' { Write-Host ''; Write-Host $msg -ForegroundColor White }
    default { Write-Host ('    ' + $msg) }
  }
  if ($hint) { Write-Host ('      How to fix: ' + $hint) -ForegroundColor DarkGray }
  Write-Log ("[{0}] {1}{2}" -f $kind, $msg, $(if ($hint) { ' | How to fix: ' + $hint } else { '' }))
}

# Running external commands (winget/git/npm). PowerShell 5.1 with ErrorActionPreference=Stop turns EVERY stderr line (e.g. "npm warn",
# git's "From https://github.com/…") into a terminating error when 2>&1 is used → set Continue locally and trust only the exit code.
# Writes each line to the log with the $tag prefix. Returns @{ code; out }.
function Invoke-Native([string]$tag, [string]$exe, [string[]]$argv) {
  $ErrorActionPreference = 'Continue'
  $lines = New-Object System.Collections.Generic.List[string]
  $code = $null
  try {
    & $exe @argv 2>&1 | ForEach-Object { $l = [string]$_; $lines.Add($l); Write-Log ("  ${tag}: " + $l) }
    $code = $LASTEXITCODE
  } catch {
    $lines.Add($_.Exception.Message); Write-Log ("  ${tag}: " + $_.Exception.Message); $code = 1
  }
  if ($null -eq $code) { $code = 0 }
  return @{ code = [int]$code; out = $lines }
}

# Latest release tag (v*) on GitHub, or '' if there is no tag / it cannot be read.
function Get-LatestTag {
  $r = Invoke-Native 'git' 'git' @('ls-remote', '--tags', '--refs', '--sort=-v:refname', $Repo, 'v*')
  if ($r.code -ne 0) { return '' }
  foreach ($l in $r.out) { if ($l -match 'refs/tags/(v\S+)$') { return $Matches[1] } }
  return ''
}

function Update-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $links = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'
  $env:Path = (@($machine, $user, $links) | Where-Object { $_ }) -join ';'
}

function Find-Exe([string]$name) {
  $c = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return $c.Source }
  return $null
}

function Get-NodeMajor {
  $exe = Find-Exe 'node'
  if (-not $exe) { return $null }
  try {
    $v = (& $exe --version 2>$null | Select-Object -First 1)
    if ($v -match '^v(\d+)\.') { return @{ major = [int]$Matches[1]; text = $v.Trim(); path = $exe } }
  } catch { }
  return $null
}

function Find-Chrome {
  $cands = @(
    $env:CHROME_PATH,
    (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
  )
  foreach ($c in $cands) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }
  return $null
}

function Test-Winget { return [bool](Find-Exe 'winget') }

# Install one package via winget: try --scope user first (no admin needed), otherwise install normally (may show a UAC prompt).
function Install-WingetPackage([string]$id, [string]$label) {
  $common = @('install', '--id', $id, '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
  Say 'info' ("Installing $label via winget ($id)…")
  Write-Log ("winget " + ($common -join ' ') + ' --scope user')
  $code = (Invoke-Native 'winget' 'winget' ($common + @('--scope', 'user'))).code
  if ($code -ne 0) {
    Write-Log ("winget --scope user exited with $code, trying a machine-wide install")
    Say 'info' ("No per-user package, installing machine-wide (Windows may ask for admin, click Yes)…")
    $code = (Invoke-Native 'winget' 'winget' $common).code
  }
  Update-SessionPath
  return $code
}

function Test-Online {
  try {
    $r = Invoke-WebRequest -Uri 'https://github.com' -Method Head -UseBasicParsing -TimeoutSec 8
    return ($r.StatusCode -ge 200 -and $r.StatusCode -lt 400)
  } catch { return $false }
}

function New-LumIcon([string]$file) {
  if (Test-Path -LiteralPath $file) { return $true }
  try {
    Add-Type -AssemblyName System.Drawing
    $bmp = New-Object System.Drawing.Bitmap 64, 64
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::FromArgb(255, 17, 17, 16))
    $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 107, 44))
    $g.FillRectangle($brush, 22, 10, 20, 44)
    $g.Dispose()
    $icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
    $fs = [System.IO.File]::Create($file)
    $icon.Save($fs)
    $fs.Close()
    return $true
  } catch { Write-Log ("icon creation failed: " + $_.Exception.Message); return $false }
}

function New-Shortcut([string]$lnk, [string]$target, [string]$workDir, [string]$icon) {
  $sh = New-Object -ComObject WScript.Shell
  $s = $sh.CreateShortcut($lnk)
  $s.TargetPath = $target
  $s.WorkingDirectory = $workDir
  $s.WindowStyle = 7
  $s.Description = 'WhynotFree: build vertical videos from templates'
  if ($icon -and (Test-Path -LiteralPath $icon)) { $s.IconLocation = $icon }
  $s.Save()
}

function Invoke-Main {
  Write-Log '================================================================'
  Write-Log ("Installing WhynotFree{0}. InstallDir=$InstallDir" -f $(if ($DryRun) { ' (DryRun)' } else { '' }))
  Write-Host ''
  Write-Host 'WhynotFree: Windows installer' -ForegroundColor White
  if ($DryRun) { Write-Host '(-DryRun: check only, installs nothing)' -ForegroundColor Cyan }
  Write-Host ("Log: $LogFile") -ForegroundColor DarkGray

  # ---- 1. Machine ----
  Say 'head' '1. Machine check'
  $os = [Environment]::OSVersion.Version
  if ($os.Major -ge 10) { Say 'ok' ("Windows $($os.Major).$($os.Minor) build $($os.Build)") }
  else { Say 'fail' "Windows too old ($os)" 'Windows 10 or 11 required.' }
  Say 'ok' ("PowerShell $($PSVersionTable.PSVersion)")
  if (-not [Environment]::Is64BitOperatingSystem) { Say 'fail' 'Windows 32-bit' 'WhynotFree needs 64-bit Windows.' }

  $drive = (Split-Path -Qualifier ([System.IO.Path]::GetFullPath($InstallDir)))
  try {
    $disk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter ("DeviceID='{0}'" -f $drive)
    $freeGB = [math]::Round($disk.FreeSpace / 1GB, 1)
    if ($freeGB -ge $MIN_FREE_GB) { Say 'ok' ("Drive $drive has $freeGB GB free") }
    else { Say 'fail' ("Drive $drive has only $freeGB GB left (needs at least $MIN_FREE_GB GB)") 'Free up some files, or install on another drive: install.ps1 -InstallDir D:\WhynotFree\app' }
  } catch { Say 'warn' 'Could not read the disk size' }

  $online = Test-Online
  if ($online) { Say 'ok' 'Online, GitHub reachable' }
  else { Say 'fail' 'Cannot reach github.com' 'Check your network / proxy / VPN and run the installer again.' }

  $hasWinget = Test-Winget
  if ($hasWinget) { Say 'ok' 'winget found (Windows package installer)' }
  else {
    Say 'warn' 'winget is not installed' 'Open Microsoft Store, search for "App Installer", click Update/Install, then run the installer again. Or install by hand: Node 22+ (nodejs.org), ffmpeg (gyan.dev/ffmpeg), Chrome, Git (git-scm.com).'
  }

  # ---- 2. Required software ----
  Say 'head' '2. Required software'
  Update-SessionPath
  $deps = @(
    @{ key = 'node'; label = 'Node.js 22+'; id = 'OpenJS.NodeJS.LTS'; manual = 'Download the LTS build at https://nodejs.org and install it.' },
    @{ key = 'ffmpeg'; label = 'ffmpeg'; id = 'Gyan.FFmpeg'; manual = 'Download from https://www.gyan.dev/ffmpeg/builds/ and add the bin folder to PATH.' },
    @{ key = 'chrome'; label = 'Google Chrome'; id = 'Google.Chrome'; manual = 'Download from https://www.google.com/chrome/' },
    @{ key = 'git'; label = 'Git'; id = 'Git.Git'; manual = 'Download from https://git-scm.com/download/win' }
  )
  foreach ($d in $deps) {
    $found = $null; $detail = ''
    switch ($d.key) {
      'node' { $n = Get-NodeMajor; if ($n -and $n.major -ge $MIN_NODE) { $found = $n.path; $detail = $n.text } elseif ($n) { $detail = "have $($n.text), need v$MIN_NODE or newer" } }
      'ffmpeg' { $found = Find-Exe 'ffmpeg' }
      'chrome' { $found = Find-Chrome }
      'git' { $found = Find-Exe 'git' }
    }
    if ($found) { Say 'ok' ("$($d.label): found ($(if ($detail) { $detail } else { $found }))"); continue }
    $why = $(if ($detail) { " ($detail)" } else { '' })
    if ($DryRun) {
      if ($hasWinget) { Say 'plan' ("$($d.label): missing$why → will install: winget install --id $($d.id) -e --scope user") }
      else { Say 'fail' ("$($d.label): missing$why") $d.manual }
      continue
    }
    if (-not $hasWinget) { Say 'fail' ("$($d.label): missing$why") $d.manual; continue }
    $code = Install-WingetPackage $d.id $d.label
    $ok = $false
    switch ($d.key) {
      'node' { $n = Get-NodeMajor; $ok = [bool]($n -and $n.major -ge $MIN_NODE) }
      'ffmpeg' { $ok = [bool](Find-Exe 'ffmpeg') }
      'chrome' { $ok = [bool](Find-Chrome) }
      'git' { $ok = [bool](Find-Exe 'git') }
    }
    if ($ok) { Say 'ok' ("$($d.label): installed") }
    else { Say 'fail' ("$($d.label): install failed (winget code $code)") ("Close this window, reopen WhynotFree-Setup.cmd (the new PATH only exists in a new window). Still failing, install by hand: " + $d.manual) }
  }

  $n = Get-NodeMajor
  $needCore = (-not (Find-Exe 'git')) -or (-not $n) -or ($n.major -lt $MIN_NODE)
  if ($needCore -and -not $DryRun) {
    Say 'head' 'Stopping'
    Say 'fail' "Git or Node $MIN_NODE+ is missing, so the code cannot be fetched" 'Fix the ✗ items above and run the installer again (re-running is safe).'
    return 1
  }

  # ---- 3. WhynotFree code ----
  Say 'head' '3. WhynotFree code'
  $want = $Ref
  if (-not $want) {
    if (Find-Exe 'git') { $want = Get-LatestTag }
    if ($want) { Say 'ok' "Latest release: $want" }
    else { Say 'warn' 'The repo has no release tag (v*) yet: using the main branch, the newest unreleased code' 'To pin a fixed version: install.ps1 -Ref <tag or commit>' }
  } else { Say 'info' "Installing -Ref $want" }
  $isGit = Test-Path -LiteralPath (Join-Path $InstallDir '.git')
  $isEmpty = -not (Test-Path -LiteralPath $InstallDir) -or -not (Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($isGit) {
    if ($DryRun) { Say 'plan' ("Already at $InstallDir → will update " + $(if ($want) { "to $want (git fetch + checkout)" } else { '(git pull --ff-only)' })) }
    else {
      if ($want) {
        $c = Invoke-Native 'git' 'git' @('-C', $InstallDir, 'fetch', '--quiet', '--tags', 'origin')
        if ($c.code -eq 0) { $c = Invoke-Native 'git' 'git' @('-C', $InstallDir, 'checkout', '--quiet', $want) }
        # -Ref is a branch name: after checkout, pull that branch's latest
        if ($c.code -eq 0 -and (Invoke-Native 'git' 'git' @('-C', $InstallDir, 'symbolic-ref', '-q', 'HEAD')).code -eq 0) { $c = Invoke-Native 'git' 'git' @('-C', $InstallDir, 'pull', '--ff-only', '--quiet') }
      } else { $c = Invoke-Native 'git' 'git' @('-C', $InstallDir, 'pull', '--ff-only') }
      if ($c.code -eq 0) { Say 'ok' ("Updated the code at $InstallDir" + $(if ($want) { " ($want)" } else { '' })) }
      else { Say 'warn' 'Could not update (local changes or no network), using the current version' "Merge by hand: cd `"$InstallDir`"; git stash; git pull; git stash pop" }
    }
  } elseif ($isEmpty) {
    if ($DryRun) { Say 'plan' ("Will download the code: git clone $Repo `"$InstallDir`"" + $(if ($want) { " then checkout $want" } else { '' })) }
    else {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallDir) | Out-Null
      $r = Invoke-Native 'git' 'git' @('clone', '--quiet', $Repo, $InstallDir)
      if ($r.code -eq 0 -and $want) { $r = Invoke-Native 'git' 'git' @('-C', $InstallDir, 'checkout', '--quiet', $want) }
      if ($r.code -eq 0) { Say 'ok' ("Downloaded the code into $InstallDir" + $(if ($want) { " ($want)" } else { '' })) }
      else { Say 'fail' 'Downloading the code from GitHub failed' 'Check the network (and that -Ref exists) and run again. See install.log for details.'; return 1 }
    }
  } else {
    Say 'fail' "The folder $InstallDir has files but is not a git clone" 'Rename/delete that folder, or install elsewhere: install.ps1 -InstallDir <empty folder>'
    if (-not $DryRun) { return 1 }
  }

  # ---- 4. Libraries ----
  Say 'head' '4. Libraries (npm install)'
  if ($DryRun) {
    if (Test-Path -LiteralPath (Join-Path $InstallDir 'node_modules\hyperframes')) { Say 'plan' 'node_modules exists → will re-run npm install (fast, only fills in what is missing)' }
    else { Say 'plan' 'Will run: npm install (downloads about 300 MB, 2–5 minutes)' }
  } else {
    Push-Location $InstallDir
    try {
      Say 'info' 'Running npm install (takes 2–5 minutes the first time)…'
      $code = (Invoke-Native 'npm' 'npm.cmd' @('install', '--no-audit', '--no-fund')).code
      if ($code -eq 0) { Say 'ok' 'Libraries + Vietnamese fonts installed' }
      else { Say 'fail' "npm install failed (code $code)" "See install.log. Try again: cd `"$InstallDir`"; npm install" ; return 1 }
    } finally { Pop-Location }
  }

  # ---- 5. Shortcut ----
  Say 'head' '5. Shortcut'
  $launcher = Join-Path $InstallDir 'install\windows\start.cmd'
  if (-not $DryRun -and -not (Test-Path -LiteralPath $launcher)) {
    # the version on GitHub has no launcher yet (older than this installer): copy the bundled launcher into its own folder
    $own = $(if ($PSScriptRoot) { Join-Path $PSScriptRoot 'start.cmd' } else { $null })
    if ($own -and (Test-Path -LiteralPath $own)) {
      $ldir = Join-Path $BaseDir 'launcher'
      New-Item -ItemType Directory -Force -Path $ldir | Out-Null
      Copy-Item -LiteralPath $own, (Join-Path $PSScriptRoot 'start.ps1') -Destination $ldir -Force
      $launcher = Join-Path $ldir 'start.cmd'
    }
  }
  $icon = Join-Path $BaseDir 'whynotfree.ico'
  $desktop = [Environment]::GetFolderPath('Desktop')
  $startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'WhynotFree.lnk'
  $desk = Join-Path $desktop 'WhynotFree.lnk'
  if ($NoShortcut) { Say 'info' 'Skipping shortcuts (-NoShortcut)' }
  elseif ($DryRun) {
    foreach ($l in @($desk, $startMenu)) {
      if (Test-Path -LiteralPath $l) { Say 'ok' "Exists: $l (will rewrite it with the right target)" } else { Say 'plan' "Will create: $l → $launcher" }
    }
  } elseif (-not (Test-Path -LiteralPath $launcher)) {
    Say 'fail' 'Launcher start.cmd not found' 'Run it by hand: cd into the app folder and run npm start'
  } else {
    New-LumIcon $icon | Out-Null
    try {
      New-Shortcut $desk $launcher $InstallDir $icon
      New-Shortcut $startMenu $launcher $InstallDir $icon
      Say 'ok' 'Created the "WhynotFree" shortcuts on the Desktop and Start Menu'
    } catch { Say 'warn' ('Shortcut creation failed: ' + $_.Exception.Message) "Open the app with: `"$launcher`"" }
  }

  # ---- Summary ----
  Say 'head' 'Result'
  if ($DryRun) {
    if ($script:Failed) { Say 'fail' "$($script:Failed) items must be fixed by hand before installing (see ✗ above)" }
    else { Say 'ok' 'The machine is ready. Run again without -DryRun to install for real.' }
    return [int]($script:Failed -gt 0)
  }
  if ($script:Failed) {
    Say 'fail' "Install finished but $($script:Failed) items failed (see ✗ above, details in $LogFile)"
    return 1
  }
  Say 'ok' 'Install finished. Open WhynotFree with the "WhynotFree" shortcut on the Desktop.'
  Write-Host '    On first launch the app shows the "Machine check" screen to enter an AI key or connect Claude Code.' -ForegroundColor DarkGray
  if (-not $NoLaunch -and (Test-Path -LiteralPath $launcher)) {
    Say 'info' 'Opening WhynotFree…'
    Start-Process -FilePath $launcher -WorkingDirectory $InstallDir -WindowStyle Minimized
  }
  return 0
}

$code = 1
try { $code = Invoke-Main }
catch {
  Say 'fail' ('Unexpected error: ' + $_.Exception.Message) "Attach $LogFile when reporting it."
  Write-Log ($_ | Out-String)
}
Write-Log ("Finished, code $code")
# when run via `irm | iex` do not exit (that would close the user's PowerShell window)
$ErrorActionPreference = $savedEAP; $ProgressPreference = $savedPP; $OutputEncoding = $savedOE
if ($savedCOE) { try { [Console]::OutputEncoding = $savedCOE } catch { } }
if ($PSCommandPath) { exit $code }
