# WhynotFree launcher (start.cmd calls this file, hidden window):
#   server already running on port 4400 → just open the browser;
#   not running → start `node server/server.mjs` in a hidden window, wait for port 4400 (up to 90 seconds), then open the browser.
# Server log: %LOCALAPPDATA%\WhynotFree\server.log (+ server.err.log). Error → message box with the log path.
# This file must be saved as UTF-8 with BOM (Windows PowerShell 5.1 only reads non-ASCII text correctly then).
param([string]$AppDir = '', [int]$Port = 4400, [switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$BaseDir = Join-Path $env:LOCALAPPDATA 'WhynotFree'
New-Item -ItemType Directory -Force -Path $BaseDir | Out-Null
$Url = "http://127.0.0.1:$Port/"

function Show-Error([string]$msg) {
  try { (New-Object -ComObject WScript.Shell).Popup($msg, 0, 'WhynotFree', 16) | Out-Null } catch { Write-Host $msg }
}
function Test-WhynotFree {
  try {
    $r = Invoke-WebRequest -Uri ($Url + 'api/version') -UseBasicParsing -TimeoutSec 2
    return ($r.StatusCode -eq 200 -and $r.Content -match '"version"')
  } catch { return $false }
}
function Test-PortBusy {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $iar = $c.BeginConnect('127.0.0.1', $Port, $null, $null); $ok = $iar.AsyncWaitHandle.WaitOne(400); if ($ok) { $c.EndConnect($iar) }; return $ok -and $c.Connected }
  catch { return $false } finally { $c.Close() }
}

if (-not $AppDir) {
  $here = Resolve-Path (Join-Path $PSScriptRoot '..\..') -ErrorAction SilentlyContinue
  if ($here -and (Test-Path -LiteralPath (Join-Path $here 'server\server.mjs'))) { $AppDir = $here.Path }
  else { $AppDir = Join-Path $BaseDir 'app' }
}
if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'server\server.mjs'))) {
  Show-Error "WhynotFree not found at $AppDir.`nRun the WhynotFree-Setup.cmd installer again."
  exit 1
}

if (-not (Test-WhynotFree)) {
  if (Test-PortBusy) {
    Show-Error "Port $Port is used by another program, WhynotFree cannot start.`nClose that program, or restart the machine and open WhynotFree again."
    exit 1
  }
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($machine, $user, (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links')) | Where-Object { $_ }) -join ';'
  $node = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $node) { Show-Error "Node.js is not installed.`nRun the WhynotFree-Setup.cmd installer again."; exit 1 }
  $env:PORT = "$Port"
  $log = Join-Path $BaseDir 'server.log'
  $err = Join-Path $BaseDir 'server.err.log'
  $proc = Start-Process -FilePath $node.Source -ArgumentList 'server/server.mjs' -WorkingDirectory $AppDir -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError $err -PassThru
  Set-Content -LiteralPath (Join-Path $BaseDir 'server.pid') -Value $proc.Id -Encoding ASCII
  $deadline = (Get-Date).AddSeconds(90)
  while (-not (Test-WhynotFree)) {
    if ((Get-Date) -gt $deadline) {
      try { Stop-Process -Id $proc.Id -Force } catch { }
      Remove-Item -LiteralPath (Join-Path $BaseDir 'server.pid') -ErrorAction SilentlyContinue
      Show-Error "WhynotFree did not start within 90 seconds.`nSee the error in:`n$err"
      exit 1
    }
    Start-Sleep -Milliseconds 500
  }
}
if (-not $NoBrowser) { Start-Process $Url }
exit 0
