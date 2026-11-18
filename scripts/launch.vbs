' Runs launch.ps1 with no console window at all. A console that is merely minimised or
' hidden after it opens still gets a tile from window managers such as komorebi.
Set shell = CreateObject("WScript.Shell")
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & folder & "\launch.ps1""", 0, False
