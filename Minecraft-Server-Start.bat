@echo off
setlocal
REM ============================================================
REM  Minecraft Server - double-click to START the server straight away.
REM  Runs a server on THIS computer. The world, server.jar and
REM  settings live in the "server" folder next to this file. This window
REM  becomes the server console: type commands, and "stop" saves and quits.
REM  Needs Node.js 22+ (offered below). Java is downloaded for
REM  you from the menu if it's missing.
REM ============================================================
title Minecraft Server (console)
pushd "%~dp0"
if not exist "%~dp0mc-local.mjs" (
  echo  mc-local.mjs is missing - keep this file in the same folder as mc-local.mjs.
  echo  Opened it from inside a .zip? Extract the whole zip first: right-click it, Extract All,
  echo  then double-click "%~nx0" in the extracted folder.
  pause
  exit /b 1
)

where node >nul 2>&1 || goto :need_node
node -e "process.exit(+process.versions.node.split('.')[0] >= 22 ? 0 : 1)" || goto :old_node

node "%~dp0mc-local.mjs" menu --start --dir "%~dp0server"
set "MCCODE=%errorlevel%"
if not "%MCCODE%"=="0" pause
exit /b %MCCODE%

:old_node
for /f "delims=" %%V in ('node --version') do echo  Node.js %%V is too old - version 22 or newer is needed.
goto :get_node

:need_node
echo  Node.js is needed to run the server (free, about 30 MB).

:get_node
echo.
where winget >nul 2>&1 || goto :browser
choice /c YN /m " Install Node.js LTS now with winget"
if errorlevel 2 goto :browser
winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
if not "%errorlevel%"=="0" (
  echo.
  echo  winget could not install Node.js.
  goto :browser
)
echo.
echo  Done. Close this window and double-click "%~nx0" again.
pause
exit /b

:browser
echo  Opening https://nodejs.org - install the LTS version, then run this file again.
start "" https://nodejs.org/en/download
pause
exit /b 1
