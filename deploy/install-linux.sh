#!/usr/bin/env bash
# HtecBooks installer / updater for Ubuntu or Debian.
#
#   sudo bash deploy/install-linux.sh                          # install or update HtecBooks
#   sudo bash deploy/install-linux.sh --domain pay.htecmarine.com   # also install Caddy (HTTPS)
#
# Safe to run again to update: your data (/opt/htecbooks/data), backups and .env are kept.
set -euo pipefail

APP_DIR=/opt/htecbooks
APP_USER=htecbooks
DOMAIN=""
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a value}"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
command -v apt-get >/dev/null || { echo "This script supports Ubuntu/Debian (apt)."; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$SRC/server.js" ] || { echo "Run this from the HtecBooks folder."; exit 1; }

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

say "Installing base packages"
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg rsync >/dev/null

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  say "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "Node $(node -v)"

say "Copying HtecBooks to $APP_DIR"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR/data" "$APP_DIR/backups"
rsync -a --delete --exclude data --exclude backups --exclude .env --exclude node_modules --exclude .git "$SRC/" "$APP_DIR/"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund --loglevel=error
if [ ! -f .env ]; then
  cp .env.example .env
  [ -n "$DOMAIN" ] && sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=https://$DOMAIN#" .env
  echo "Created $APP_DIR/.env: fill in the email and Stripe settings."
fi
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 600 .env
chmod 700 data backups

say "Setting up the HtecBooks service"
cat > /etc/systemd/system/htecbooks.service <<EOF
[Unit]
Description=HtecBooks accounting
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$(command -v node) --no-warnings server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$APP_DIR/data $APP_DIR/backups

[Install]
WantedBy=multi-user.target
EOF

# Daily backup at 23:30, keeps the newest 60 copies in $APP_DIR/backups
cat > /etc/systemd/system/htecbooks-backup.service <<EOF
[Unit]
Description=HtecBooks database backup
[Service]
Type=oneshot
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$(command -v node) --no-warnings scripts/backup.js
EOF
cat > /etc/systemd/system/htecbooks-backup.timer <<EOF
[Unit]
Description=Daily HtecBooks backup
[Timer]
OnCalendar=*-*-* 23:30:00
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now htecbooks.service htecbooks-backup.timer >/dev/null
systemctl restart htecbooks.service

if [ -n "$DOMAIN" ]; then
  say "Installing Caddy for https://$DOMAIN"
  if ! command -v caddy >/dev/null; then
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq && apt-get install -y -qq caddy >/dev/null
  fi
  cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	# The internet (customers, Stripe) can reach only the payment pages.
	@public path /pay/* /stripe/webhook
	handle @public {
		reverse_proxy localhost:3000
	}
	# Everything else only from the office network.
	@office remote_ip private_ranges
	handle @office {
		reverse_proxy localhost:3000
	}
	respond "Not found" 404
}
EOF
  systemctl enable caddy >/dev/null && systemctl reload-or-restart caddy
fi

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  say "Opening the firewall"
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do ufw allow from "$net" to any port 3000 proto tcp >/dev/null; done
  [ -n "$DOMAIN" ] && { ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; }
fi

sleep 2
if systemctl is-active --quiet htecbooks; then
  IP=$(hostname -I | awk '{print $1}')
  say "HtecBooks is running"
  echo "  Office PCs:  http://$IP:3000   (or http://$(hostname):3000)"
  [ -n "$DOMAIN" ] && echo "  Customers:   https://$DOMAIN/pay/..."
  echo "  Settings:    sudo nano $APP_DIR/.env   then   sudo systemctl restart htecbooks"
  echo "  Logs:        journalctl -u htecbooks -f"
else
  echo "HtecBooks did not start. See: journalctl -u htecbooks -n 50"; exit 1
fi
