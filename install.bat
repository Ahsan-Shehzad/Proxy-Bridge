@echo off
cls
pushd "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] Installation failed.
    color 0C
) else (
    echo.
    echo [SUCCESS] Installation successful.
)
popd
pause
