@echo off
setlocal
pushd "%~dp0"
if errorlevel 1 exit /b 1

set "runner=.venv-valis\Scripts\python.exe"
if exist "%runner%" goto setup
set "runner=py -3.11"
%runner% -c "import sys; sys.exit(sys.maxsize <= 2**32)" >nul 2>&1
if not errorlevel 1 goto setup
set "runner=.venv\Scripts\python.exe"
if exist "%runner%" goto setup
where uv >nul 2>&1
if not errorlevel 1 (
    set "runner=uv run --no-project --python 3.11"
    goto setup
)
for %%P in (py python) do (
    %%P -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>&1
    if not errorlevel 1 (
        set "runner=%%P"
        goto setup
    )
)
echo Could not find a working Python or uv. Install 64-bit Python 3.12 or uv, then reopen this installer.
goto failed

:setup
%runner% workstation_update.py --setup-valis
if errorlevel 1 goto failed
echo VALIS is ready. Start the workstation shortcut to use the new methods.
popd
exit /b 0

:failed
echo VALIS setup did not complete. See the error above and the optional worker instructions in README.md.
pause
popd
exit /b 1
