@echo off
setlocal
set "DIR=%~dp0"
set "DIR=%DIR:~0,-1%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $d = [Environment]::GetFolderPath('Desktop'); $p = Join-Path $d 'DeepShelf.lnk'; $s = $ws.CreateShortcut($p); $s.TargetPath = (Join-Path '%DIR%' 'start.cmd'); $s.WorkingDirectory = '%DIR%'; $s.IconLocation = (Join-Path '%DIR%' 'deepshelf.ico') + ',0'; $s.Description = 'DeepShelf - deep-archive research'; $s.WindowStyle = 7; $s.Save(); Write-Host ('Desktop shortcut created: ' + $p)"
echo.
pause
