@echo off
chcp 65001 >nul
title 防艾知识抢答 - 服务端
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo  [!] 没有检测到 Node.js
  echo      请先安装：https://nodejs.org  （选 LTS 版本，一路下一步）
  echo.
  pause
  exit /b 1
)

echo.
echo  正在启动防艾抢答服务...
echo  两秒后自动打开工作人员端页面
echo.

start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8080/admin"

node server.js

echo.
echo  服务已停止。按任意键关闭窗口。
pause >nul
