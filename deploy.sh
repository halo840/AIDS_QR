#!/usr/bin/env bash
# 阿里云 / 任意 Linux 服务器一键部署脚本
# 用法（在服务器上以 root 执行）：
#   bash deploy.sh
# 前置：Scan_QR.tar.gz 已上传到 /root/
set -euo pipefail

APP_DIR=/opt/fangai-quiz
PORT=8080
TARBALL=${1:-/root/Scan_QR.tar.gz}

echo "==> 检查 Node.js"
if ! command -v node >/dev/null 2>&1; then
  echo "    未安装，开始安装 Node.js 20 ..."
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -y
    apt-get install -y ca-certificates curl gnupg
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
    apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
    (command -v dnf >/dev/null 2>&1 && dnf install -y nodejs) || yum install -y nodejs
  else
    echo "    不认识这个发行版，请手动装 Node.js 18+ 后重跑"
    exit 1
  fi
fi
echo "    node $(node -v)"

echo "==> 解压到 $APP_DIR"
mkdir -p "$APP_DIR"
tar -xzf "$TARBALL" -C "$APP_DIR" --strip-components=1

echo "==> 写 systemd 服务（开机自启、崩溃自动重启）"
cat > /etc/systemd/system/fangai-quiz.service <<EOF
[Unit]
Description=Fangai Quiz (防艾知识抢答)
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
Environment=PORT=$PORT
Environment=ADMIN_CODE=${ADMIN_CODE:-}
ExecStart=/usr/bin/env node server.js
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable fangai-quiz >/dev/null 2>&1
systemctl restart fangai-quiz

echo "==> 放行本机防火墙 $PORT"
if command -v ufw >/dev/null 2>&1; then
  ufw allow "$PORT"/tcp >/dev/null 2>&1 || true
fi
if command -v firewall-cmd >/dev/null 2>&1; then
  firewall-cmd --permanent --add-port="$PORT"/tcp >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
fi

sleep 2
if systemctl is-active --quiet fangai-quiz; then
  IP=$(curl -s --max-time 5 https://api.ipify.org || hostname -I | awk '{print $1}')
  echo ""
  echo "==================================================="
  echo "  部署完成"
  echo "  学生端：   http://$IP:$PORT/"
  echo "  工作人员端：http://$IP:$PORT/admin"
  echo "  默认口令：  2026（重新部署时可用 ADMIN_CODE=xxx bash deploy.sh 覆盖）"
  echo "  日志：      journalctl -u fangai-quiz -f"
  echo "==================================================="
  echo ""
  echo "如果外网打不开，去阿里云控制台「安全组」放行 TCP $PORT"
else
  echo "启动失败，查看： journalctl -u fangai-quiz -n 50 --no-pager"
  exit 1
fi
