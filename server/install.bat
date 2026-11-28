@echo off
cd /d "%~dp0"
set PYTHONPATH=%~dp0
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_windows.ps1"
