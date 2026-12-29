@echo off
cd /d "%~dp0"
chcp 65001 >nul
title ai-self-growing-rpg-world
"%~dp0runtime\node.exe" --experimental-strip-types "%~dp0start.mjs"
echo.
echo Game stopped. You can close this window.
pause
