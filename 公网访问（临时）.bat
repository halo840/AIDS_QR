@echo off
chcp 65001 >nul
title 防艾抢答 - 公网临时访问
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo  [!] 没有检测到 Node.js，请先安装 https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist cloudflared.exe (
  echo.
  echo  首次使用，正在下载 cloudflared（约 40MB，只需一次）...
  echo.
  curl.exe -L --fail -o cloudflared.exe https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
  if errorlevel 1 (
    echo.
    echo  下载失败。请手动下载后放到本目录：
    echo  https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
    echo.
    pause
    exit /b 1
  )
)

echo.
echo  正在启动游戏服务...
start "防艾抢答服务" cmd /c "node server.js"
timeout /t 3 >nul

powershell -NoProfile -ExecutionPolicy Bypass -File "tools\tunnel.ps1"

echo.
echo  隧道已关闭。
pause
