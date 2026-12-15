# Uninstall WhynotFree from Windows.
#   powershell -ExecutionPolicy Bypass -File install\windows\uninstall.ps1 [-Purge] [-Yes] [-DryRun]
# Removes: %LOCALAPPDATA%\WhynotFree (app code, launcher, logs) + Desktop/Start Menu shortcuts; stops the WhynotFree server running from there.
# KEEPS (unless -Purge): ~/.whynotfree (entered AI keys, my voices, template packs, drafts)
#   and built videos: jobs/, edits/ in the app folder are moved to ~/.whynotfree/backup-<date time>/ before deleting.
# -Purge: also deletes ~/.whynotfree and keeps no built videos. Only deletes when the path looks like a WhynotFree folder
#   (name contains "whynotfree", not a drive root / user / system folder); if WHYNOTFREE_HOME points elsewhere it refuses, delete by hand.
# Any failed step → exit code 1.
# Does not remove Node, ffmpeg, Chrome or Git (the machine may use them for other work): remove them in Settings > Apps if you want.
# This file must be saved as UTF-8 with BOM (Windows PowerShell 5.1 only reads non-ASCII text correctly then).
param([switch]$Purge, [switch]$Yes, [switch]$DryRun)

$ErrorActionPreference = 'Stop'
try { $utf8 = New-Object System.Text.UTF8Encoding $false; [Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8 } catch { }

$BaseDir = Join-Path $env:LOCALAPPDATA 'WhynotFree'
$AppDir = Join-Path $BaseDir 'app'
$UserData = $(if ($env:WHYNOTFREE_HOME) { $env:WHYNOTFREE_HOME } else { Join-Path $HOME '.whynotfree' })
$links = @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'WhynotFree.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'WhynotFree.lnk'))

$script:Failed = 0
function Say([string]$kind, [string]$msg) {
  switch ($kind) {
    'ok' { Write-Host ('  ✓ ' + $msg) -ForegroundColor Green }
    'fail' { Write-Host ('  ✗ ' + $msg) -ForegroundColor Red; $script:Failed++ }
    'plan' { Write-Host ('  → ' + $msg) -ForegroundColor Cyan }
    default { Write-Host ('    ' + $msg) }
  }
}

# Is this data folder safe to delete with -Purge? Returns '' if yes, or the reason it refuses.
function Test-PurgeTarget([string]$dir) {
  try { $full = [System.IO.Path]::GetFullPath($dir).TrimEnd('\', '/') } catch { return 'invalid path' }
  if (-not $full -or $full.Length -le 3) { return 'it is a drive root' }
  $protected = @($HOME, $env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:SystemRoot, $env:ProgramData, $env:PUBLIC,
    [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('MyDocuments')) | Where-Object { $_ } | ForEach-Object { [System.IO.Path]::GetFullPath($_).TrimEnd('\', '/') }
  foreach ($p in $protected) {
    if ($full -ieq $p) { return "it is a system/user folder ($p)" }
    if ($p.StartsWith($full + '\', [System.StringComparison]::OrdinalIgnoreCase)) { return "it contains a system/user folder ($p)" }
  }
  if ((Split-Path -Leaf $full) -notmatch 'whynotfree') { return 'the folder name does not contain "whynotfree"' }
  return ''
}

Write-Host ''
Write-Host 'Uninstall WhynotFree' -ForegroundColor White
if ($DryRun) { Write-Host '(-DryRun: deletes nothing)' -ForegroundColor Cyan }
Write-Host ("  Will delete: $BaseDir and the WhynotFree shortcuts")
$purgeWhy = $(if ($Purge) { Test-PurgeTarget $UserData } else { '' })
if ($Purge -and $purgeWhy) { Say 'fail' "-Purge: NOT deleting $UserData because $purgeWhy. Check the WHYNOTFREE_HOME variable, delete it by hand if you are sure. Stopping, nothing removed."; if ($PSCommandPath) { exit 1 } else { return } }
elseif ($Purge) { Write-Host ("  -Purge: also deletes user data $UserData and built videos") -ForegroundColor Yellow }
else { Write-Host ("  Keeping: $UserData (AI keys, voices, template packs) + built videos") }

if (-not $Yes -and -not $DryRun) {
  $a = Read-Host '  Type Y then Enter to uninstall'
  if ($a -notmatch '^\s*[yY]') { Say 'info' 'Cancelled, nothing deleted.'; if ($PSCommandPath) { exit 0 } else { return } }
}

# 1. stop the WhynotFree server started by the launcher (PID in server.pid), only when it really is node running server/server.mjs
$procs = @()
$pidFile = Join-Path $BaseDir 'server.pid'
if (Test-Path -LiteralPath $pidFile) {
  try {
    $id = [int](Get-Content -LiteralPath $pidFile -TotalCount 1)
    $procs = @(Get-CimInstance Win32_Process -Filter "ProcessId=$id" | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'server[\/]server\.mjs' })
  } catch { }
}
foreach ($p in $procs) {
  if ($DryRun) { Say 'plan' "Will stop the WhynotFree server (PID $($p.ProcessId))" }
  else { try { Stop-Process -Id $p.ProcessId -Force; Start-Sleep -Milliseconds 500; Say 'ok' "Stopped the WhynotFree server (PID $($p.ProcessId))" } catch { Say 'fail' "Could not stop PID $($p.ProcessId): $($_.Exception.Message)" } }
}

# 2. keep built videos
if (-not $Purge -and (Test-Path -LiteralPath $AppDir)) {
  $keep = @('jobs', 'edits') | ForEach-Object { Join-Path $AppDir $_ } | Where-Object { (Test-Path -LiteralPath $_) -and (Get-ChildItem -LiteralPath $_ -Force | Select-Object -First 1) }
  if ($keep) {
    $bk = Join-Path $UserData ('backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    foreach ($k in $keep) {
      if ($DryRun) { Say 'plan' "Will move $k → $bk" }
      else {
        try {
          New-Item -ItemType Directory -Force -Path $bk | Out-Null
          Move-Item -LiteralPath $k -Destination $bk
          Say 'ok' "Kept $(Split-Path -Leaf $k) in $bk"
        } catch { Say 'fail' ("Could not move $k to $bk (" + $_.Exception.Message + '). Stopping the uninstall so no video is lost.'); if ($PSCommandPath) { exit 1 } else { return } }
      }
    }
  }
}

# 3. shortcuts + app folder
foreach ($l in $links) {
  if (Test-Path -LiteralPath $l) {
    if ($DryRun) { Say 'plan' "Will delete $l" } else { try { Remove-Item -LiteralPath $l -Force; Say 'ok' "Deleted $l" } catch { Say 'fail' "Could not delete $l" } }
  }
}
if (Test-Path -LiteralPath $BaseDir) {
  if ($DryRun) { Say 'plan' "Will delete $BaseDir" }
  else {
    try { Remove-Item -LiteralPath $BaseDir -Recurse -Force; Say 'ok' "Deleted $BaseDir" }
    catch { Say 'fail' ("Could not delete all of $BaseDir (" + $_.Exception.Message + '). Close WhynotFree/the browser that has files open there and run again.') }
  }
} else { Say 'ok' 'The app folder is already gone' }

# 4. user data
if ($Purge -and -not $purgeWhy -and (Test-Path -LiteralPath $UserData)) {
  if ($DryRun) { Say 'plan' "Will delete $UserData" }
  else { try { Remove-Item -LiteralPath $UserData -Recurse -Force; Say 'ok' "Deleted $UserData" } catch { Say 'fail' ("Could not delete all of $UserData (" + $_.Exception.Message + ')') } }
}

Write-Host ''
Say 'info' 'Node, ffmpeg, Chrome and Git are kept. Remove them in Settings > Apps if you no longer use them.'
$code = $(if ($script:Failed) { 1 } else { 0 })
if ($script:Failed) { Write-Host ("  $($script:Failed) steps failed (see ✗ above).") -ForegroundColor Red }
if ($PSCommandPath) { exit $code }
