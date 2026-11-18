# Builds Canto.exe, Canto's own window, into native\bin with the C# compiler that comes with
# Windows. It needs the three Edge WebView2 files in native\lib, from Microsoft's NuGet package
# Microsoft.Web.WebView2 (lib\net462 and runtimes\win-x64\native). The WebView2 runtime itself
# is part of Windows 11.
$ErrorActionPreference = 'Stop'
$lib = Join-Path $PSScriptRoot 'lib'
$bin = Join-Path $PSScriptRoot 'bin'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw 'The .NET Framework C# compiler was not found.' }
New-Item -ItemType Directory -Force $bin | Out-Null
foreach ($dll in 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll') {
  if (-not (Test-Path (Join-Path $lib $dll))) { throw "native\lib\$dll is missing." }
  Copy-Item (Join-Path $lib $dll) $bin -Force
}
$icon = Join-Path (Split-Path $PSScriptRoot -Parent) 'public\icons\canto.ico'
$output = & $csc /nologo /target:winexe /platform:x64 /optimize+ "/out:$bin\Canto.exe" "/win32icon:$icon" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll "/r:$lib\Microsoft.Web.WebView2.Core.dll" "/r:$lib\Microsoft.Web.WebView2.WinForms.dll" `
  (Join-Path $PSScriptRoot 'Canto.cs')
if ($LASTEXITCODE -ne 0) { $output; throw 'Canto.exe did not build.' }
$output
"Built $bin\Canto.exe"
