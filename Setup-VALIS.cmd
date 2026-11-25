@echo off
setlocal
pushd "%~dp0"
where uv >nul 2>&1
if errorlevel 1 goto pip
if not exist ".venv-valis\Scripts\python.exe" (
    uv venv --python 3.11 .venv-valis
    if errorlevel 1 goto failed
)
uv pip install --python ".venv-valis\Scripts\python.exe" -r requirements-valis.txt
if errorlevel 1 goto failed
goto check

:pip
if not exist ".venv-valis\Scripts\python.exe" (
    py -3.11 -m venv .venv-valis
    if errorlevel 1 goto failed
)
".venv-valis\Scripts\python.exe" -m pip install -r requirements-valis.txt
if errorlevel 1 goto failed

:check
".venv-valis\Scripts\python.exe" valis_worker.py --check
if errorlevel 1 goto failed
echo VALIS is ready. Reopen the workstation page to see the new methods.
popd
exit /b 0

:failed
echo VALIS setup did not complete. See the optional worker instructions in README.md.
pause
popd
exit /b 1
