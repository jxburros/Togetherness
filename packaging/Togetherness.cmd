@echo off
title Togetherness
rem Starts the app in the background and opens it in the browser. This window closes by itself.
rem The Windows installer brings its own Node.js; the zip uses the one on this computer.
set "TOGETHERNESS_NODE=%~dp0runtime\node.exe"
if exist "%TOGETHERNESS_NODE%" goto run
set "TOGETHERNESS_NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  echo Togetherness needs Node.js 22.13 or newer. Get it from https://nodejs.org
  echo or use the Togetherness-Setup download, which includes it.
  pause
  exit /b 1
)
:run
"%TOGETHERNESS_NODE%" "%~dp0launcher.mjs" --background
if errorlevel 1 pause
