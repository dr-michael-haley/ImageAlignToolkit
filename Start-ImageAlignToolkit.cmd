@echo off
setlocal
title ImageAlignToolkit
pushd "%~dp0"
if errorlevel 1 exit /b 1
if exist ".venv\Scripts\python.exe" goto start
where uv >nul 2>&1
if errorlevel 1 (
  py -3.12 -m venv .venv
) else (
  uv venv --python 3.12 .venv
)
if errorlevel 1 (
  echo Install uv or 64-bit Python 3.12 with the Windows Python launcher, then try again.
  if "%~1"=="" pause
  popd
  exit /b 1
)
:start
(
  ".venv\Scripts\python.exe" workstation_update.py %*
  if errorlevel 1 (
    if "%~1"=="" pause
    popd
    exit /b 1
  ) else (
    popd
    exit /b 0
  )
)
