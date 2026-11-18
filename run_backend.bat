@echo off
title MAXMARKET Backend Server
cd /d "%~dp0"
echo ============================================================
echo   Starting MAXMARKET Unified Backend Server...
echo   Storefront:  http://localhost:5000/
echo   Admin Panel: http://localhost:5000/admin.html
echo   Payment Mode: Cash on Delivery (COD) Only
echo ============================================================
python backend\app.py
pause
