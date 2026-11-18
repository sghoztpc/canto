# Installs or updates Canto for this Windows user, and adds it to the Start menu.
# Running it again updates the code. An existing data folder is never overwritten.
$ErrorActionPreference = 'Stop'
$source = Split-Path $PSScriptRoot -Parent
$target = Join-Path $env:LOCALAPPDATA 'Programs\Canto'
New-Item -ItemType Directory -Force $target | Out-Null

foreach ($folder in 'lib', 'public', 'scripts', 'test') {
  robocopy (Join-Path $source $folder) (Join-Path $target $folder) /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Could not copy $folder (robocopy code $LASTEXITCODE)" }
}
$global:LASTEXITCODE = 0
# The terminal's one dependency (node-pty, prebuilt for Windows). Without it the Terminal button opens Windows Terminal instead.
if (Test-Path (Join-Path $source 'node_modules')) {
  robocopy (Join-Path $source 'node_modules') (Join-Path $target 'node_modules') /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Could not copy node_modules (robocopy code $LASTEXITCODE)" }
  $global:LASTEXITCODE = 0
}
foreach ($file in 'server.js', 'package.json', 'package-lock.json', 'README.md', 'SPEC.md', '.gitignore') { Copy-Item (Join-Path $source $file) $target -Force }
foreach ($file in 'launch.ps1', 'launch.vbs') { Copy-Item (Join-Path $PSScriptRoot $file) $target -Force }

# Canto's own window. Build it first with native\build.ps1. If Canto is open, the old Canto.exe
# is in use and cannot be replaced, so close it first.
$bin = Join-Path $source 'native\bin'
if (-not (Test-Path (Join-Path $bin 'Canto.exe'))) { throw 'native\bin\Canto.exe is missing. Run native\build.ps1 first.' }
if (Get-Process Canto -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $target 'Canto.exe') }) { throw 'Close Canto first, so Canto.exe can be updated.' }
Copy-Item (Join-Path $bin '*') $target -Force

# Ponytail's rules and skills, kept as a git checkout so it can be updated with git pull.
$ponytail = Join-Path $target 'addons\ponytail'
if (Get-Command git -ErrorAction SilentlyContinue) {
  if (Test-Path (Join-Path $ponytail '.git')) { git -C $ponytail pull --ff-only -q 2>&1 | Out-Null }
  else { New-Item -ItemType Directory -Force (Split-Path $ponytail) | Out-Null; git clone --depth 1 -q https://github.com/DietrichGebert/ponytail $ponytail 2>&1 | Out-Null }
  if ($LASTEXITCODE -ne 0) { "Could not get Ponytail (git code $LASTEXITCODE). Canto works without it." }
  $global:LASTEXITCODE = 0
}

$data = Join-Path $target 'data'
if (-not (Test-Path $data) -and (Test-Path (Join-Path $source 'data'))) {
  Copy-Item (Join-Path $source 'data') $data -Recurse
  'Copied your chats and settings.'
}

$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Canto.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = Join-Path $target 'Canto.exe'
$link.Arguments = ''
$link.WorkingDirectory = $target
$link.IconLocation = "$target\Canto.exe,0"
$link.Description = 'Canto chat app'
$link.Save()
"Installed to $target"
"Start menu shortcut: $shortcut"
