@echo off
REM UNICREW dev launcher (ASCII only)
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
cd /d "%~dp0\.."

echo === Launching UNICREW dev server ===
echo (Closing this window will stop UNICREW)
echo.

node -e "const s = require('node:net').createServer(); s.on('error', () => { console.error('Port 1420 is unavailable. Existing apps are still running.'); process.exitCode = 1; }); s.listen(1420, '127.0.0.1', () => s.close());"
if errorlevel 1 exit /b 1
call npm run tauri:dev
