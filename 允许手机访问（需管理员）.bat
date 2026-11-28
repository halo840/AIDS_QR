@echo off
chcp 65001 >nul
set PORT=8080
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  需要管理员权限：请右键这个文件 -^> 以管理员身份运行
  echo.
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="fangai-quiz-8080" >nul 2>&1
netsh advfirewall firewall add rule name="fangai-quiz-8080" dir=in action=allow protocol=TCP localport=%PORT% profile=any >nul
if errorlevel 1 (
  echo.
  echo  添加失败。可以手动放行：控制面板 -^> Windows Defender 防火墙 -^> 高级设置
  echo.
) else (
  echo.
  echo  已放行入站 TCP %PORT%，手机现在可以访问本机了。
  echo.
)
pause
