@echo off
title Build Orbital-Setup.exe
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js 20+ not found. Download LTS from https://nodejs.org/
    pause
    exit /b 1
)

where pnpm >nul 2>nul && (
    pnpm install
    pnpm test
    pnpm dist:win
) || (
    npm install
    npm test
    npm run dist:win
)

echo.
echo Done! Check the "dist\" folder for Orbital-Setup-10.0.0.exe and Orbital-Portable-10.0.0.exe
pause
