@echo off
title LUMEN Studio installer
echo.
echo   Installing LUMEN Studio for Premiere Pro...
echo.
set "DEST=%APPDATA%\Adobe\CEP\extensions\LUMEN Studio"
if exist "%DEST%" rmdir /s /q "%DEST%"
robocopy "%~dp0LUMEN Studio" "%DEST%" /E /NFL /NDL /NJH /NJS /NP >nul
for %%V in (9 10 11 12 13 14) do reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
echo   Done!
echo.
echo   1. Restart Premiere Pro
echo   2. Window ^> Extensions ^> LUMEN Studio
echo.
pause
