@echo off
title Togetherness
where node >nul 2>nul
if errorlevel 1 (
  echo Togetherness needs Node.js 22.13 or newer. Get it from https://nodejs.org
  pause
  exit /b 1
)
node "%~dp0launcher.mjs"
if errorlevel 1 pause
