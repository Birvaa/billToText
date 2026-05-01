@echo off
echo ==========================================
echo    BillToText - Starting Application
echo ==========================================

:: Navigate to backend
cd backend

:: Create virtual environment if not exists
if not exist venv (
    echo [1/3] Creating virtual environment...
    python -m venv venv
)

:: Activate venv and install requirements
echo [2/3] Installing dependencies...
call venv\Scripts\activate
pip install -r requirements.txt

:: Create uploads directory
if not exist uploads (
    mkdir uploads
)

:: Start the server
echo [3/3] Starting Backend Server at http://localhost:8000
echo.
echo TIP: Keep this window open. Open http://localhost:8000 in your browser.
echo.
python -m uvicorn main:app --reload --port 8000

pause
