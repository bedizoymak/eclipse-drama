@echo off
rem Cift tikla: deploy.ps1'i calistirir. Pencere HER ZAMAN acik kalir, hata varsa burada gorursun.
rem Ek secenek vermek icin:  deploy.cmd -ServerOnly -Message "yazi"
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy.ps1" %*
echo.
echo ================================================================
echo  Bitti (cikis kodu: %ERRORLEVEL%). Ayrintili kayit: scripts\deploy.log
echo ================================================================
pause