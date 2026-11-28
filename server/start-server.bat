@echo off
cd /d "%~dp0"
set PYTHONPATH=%~dp0
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_windows.ps1"
