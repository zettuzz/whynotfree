@echo off
rem WhynotFree: bam dup file nay de cai WhynotFree tren Windows 10/11.
rem Chay install.ps1 (cung thu muc) voi ExecutionPolicy Bypass chi cho tien trinh nay (khong doi cau hinh may).
rem Khong co install.ps1 ben canh (chi tai rieng file .cmd) thi tai ban moi nhat tu GitHub.
rem Tham so them truyen thang cho install.ps1, vd: WhynotFree-Setup.cmd -DryRun
setlocal
chcp 65001 >nul
set "PS1=%~dp0install.ps1"
if not exist "%PS1%" (
  set "PS1=%TEMP%\whynotfree-install.ps1"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri 'https://raw.githubusercontent.com/zettuzz/whynotfree/main/install/windows/install.ps1' -OutFile $env:TEMP\whynotfree-install.ps1"
  if errorlevel 1 (
    echo.
    echo [X] Khong tai duoc bo cai tu GitHub. Kiem tra mang roi bam dup lai.
    pause
    exit /b 1
  )
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" %*
set "CODE=%ERRORLEVEL%"
echo.
pause
exit /b %CODE%
