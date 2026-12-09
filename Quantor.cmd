@echo off
cd /d "%~dp0"
if exist "%~dp0..\project-launcher\start.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\project-launcher\start.ps1"
) else (
  chcp 65001 >nul
  node scripts\launcher.mjs menu
)
if errorlevel 1 pause
