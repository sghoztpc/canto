# Opens Canto in its own Brave window, starting the local server first if it isn't running.
$ErrorActionPreference = 'Stop'
$url = 'http://localhost:4517'

# The server only listens on 127.0.0.1. Asking for "localhost" can take 2 seconds here,
# because Windows tries IPv6 first, which would look like the server being down.
function Test-Canto {
  try { (Invoke-WebRequest 'http://127.0.0.1:4517/manifest.webmanifest' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}

try {
  if (-not (Test-Canto)) {
    $log = Join-Path $PSScriptRoot 'data'
    New-Item -ItemType Directory -Force $log | Out-Null
    Start-Process node -ArgumentList 'server.js' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $log 'server.log') -RedirectStandardError (Join-Path $log 'server-errors.log')
    $tries = 0
    while (-not (Test-Canto)) {
      if (++$tries -gt 20) { throw "The Canto server did not start. See $log\server-errors.log" }
      Start-Sleep -Milliseconds 500
    }
  }
  $brave = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\brave.exe' -ErrorAction SilentlyContinue).'(default)'
  if (-not $brave) { $brave = Join-Path $env:ProgramFiles 'BraveSoftware\Brave-Browser\Application\brave.exe' }
  Start-Process $brave -ArgumentList "--app=$url"
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Canto could not start')
}
