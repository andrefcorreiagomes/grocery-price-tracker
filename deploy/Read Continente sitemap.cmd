@echo off
rem Reads Continente's sitemap and publishes the product numbers on GitHub (see read-continente-sitemap.ps1).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0read-continente-sitemap.ps1" %*
echo.
pause
