@echo off
rem Cift tikla: deploy.ps1'i calistirir. Pencere HER ZAMAN acik kalir, hata varsa burada gorursun.
rem Ek secenek vermek icin:  deploy.cmd -ServerOnly -Message "yazi"
cd /d "%~dp0.."
if "%~1"=="" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy.ps1" -Quick -Yes -NoPause
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy.ps1" -NoPause %*
)
set "DEPLOY_EXIT=%ERRORLEVEL%"
echo.
echo ================================================================
echo  Bitti (cikis kodu: %DEPLOY_EXIT%). Ayrintili kayit: scripts\deploy.log
echo ================================================================
pause
exit /b %DEPLOY_EXIT%
