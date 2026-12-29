@echo off
title Orbital PC Launcher
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js 20+ not found. Download LTS from https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo Installing Orbital PC dependencies...
    where pnpm >nul 2>nul && (pnpm install) || (npm install)
)

echo Launching Orbital PC...
where pnpm >nul 2>nul && (pnpm start) || (npm start)
