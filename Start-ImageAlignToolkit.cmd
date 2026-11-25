@echo off
setlocal
title ImageAlignToolkit
pushd "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Install the workstation environment using the commands in README.md first.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" register.py workstation
if errorlevel 1 pause
popd
