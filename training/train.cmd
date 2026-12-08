@echo off
setlocal
set "TRAIN_PYTHON=%~dp0.venv\Scripts\python.exe"
if not exist "%TRAIN_PYTHON%" (
    echo Run training\setup.cmd first.
    exit /b 1
)
"%TRAIN_PYTHON%" "%~dp0train.py" %*
exit /b %errorlevel%
