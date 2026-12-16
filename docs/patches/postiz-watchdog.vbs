' Starts postiz-watchdog.ps1 without opening a window. Used by the scheduled task "Postiz Watchdog".
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\postiz-watchdog.ps1""", 0, False
