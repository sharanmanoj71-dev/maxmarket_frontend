@echo off
title MAXMARKET WhatsApp Service (whatsapp-web.js)
cd /d "%~dp0whatsapp-service"
echo ============================================================
echo   Starting MAXMARKET WhatsApp Service (port 3001)...
echo   Scan the QR code with WhatsApp -> Linked Devices once.
echo ============================================================
node index.js
pause
