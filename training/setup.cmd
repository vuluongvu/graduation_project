@echo off
setlocal
if not exist "%~dp0.venv\Scripts\python.exe" (
    if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" (
        "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" -m venv "%~dp0.venv"
    ) else (
        py -3.13 -m venv "%~dp0.venv"
    )
    if errorlevel 1 exit /b 1
)
set "TRAIN_PYTHON=%~dp0.venv\Scripts\python.exe"
"%TRAIN_PYTHON%" -m pip install torch==2.10.0 torchvision==0.25.0 --index-url https://download.pytorch.org/whl/cu126
if errorlevel 1 exit /b 1
"%TRAIN_PYTHON%" -m pip install ultralytics==8.4.229
if errorlevel 1 exit /b 1
"%TRAIN_PYTHON%" -c "import torch; assert torch.cuda.is_available(), 'PyTorch cannot see the NVIDIA GPU'; print(torch.cuda.get_device_name())"
exit /b %errorlevel%
