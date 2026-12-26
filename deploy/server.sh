#!/usr/bin/env bash
# Sets up a fresh Ubuntu server (24.04 or 26.04) as a public demo on sandbox data, with HTTPS and no domain needed.
# It installs itself as a boot service, so a reboot deploys the latest main. Run as root:
#   deploy/server.sh <public IPv4 address>
set -euo pipefail

ip=$1
domain="${ip//./-}.sslip.io"
root=$(cd "$(dirname "$0")/.." && pwd)
secrets=/etc/ndr-rescue.secrets
tms=https://d2fx6o52qv8n2b.cloudfront.net
cd "$root"

if [ ! -e /swapfile ]; then # The image build needs more than 2 GB
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
swapon -a

if ! docker compose version > /dev/null 2>&1; then
  mkdir -p /etc/docker
  echo '{"log-driver": "local"}' > /etc/docker/daemon.json # Rotates logs
  export DEBIAN_FRONTEND=noninteractive
  apt-get -o DPkg::Lock::Timeout=300 update
  apt-get -o DPkg::Lock::Timeout=300 install -y docker.io docker-compose-v2 docker-buildx
fi

# Secrets are made here once and never leave this server.
if [ ! -s "$secrets" ]; then
  key=$(curl -fsS --retry 5 --retry-all-errors -X POST "$tms/v1/sandbox/tenants" -H 'content-type: application/json' -d '{"name":"ndr-rescue-live"}' |
    python3 -c 'import json, sys; print(json.load(sys.stdin)["api_key"])')
  (
    umask 077
    printf 'TMS_API_KEY=%s\nOPS_PASSWORD=%s\nSESSION_SECRET=%s\n' "$key" "$(openssl rand -hex 6)" "$(openssl rand -hex 32)" > "$secrets.new"
  )
  mv "$secrets.new" "$secrets"
fi

(
  umask 077
  cat "$secrets" - > .env << EOF
OPS_USERNAME=ops
DOMAIN=$domain
PUBLIC_URL=https://$domain
APP_BIND=127.0.0.1
COMPOSE_PROFILES=https
LLM_PROVIDER=none
OUTREACH_LIMIT=40
ENABLE_EVAL_HOOKS=true
SHOW_DEMO_LOGIN=true
EOF
)

cat > /etc/systemd/system/ndr-rescue.service << EOF
[Unit]
Description=Deploy the latest NDR Rescue
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
ExecStart=/bin/bash -c 'git -C $root pull --ff-only; exec $root/deploy/server.sh $ip'

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable ndr-rescue.service

docker compose up -d --build --remove-orphans
docker image prune -f
echo "NDR Rescue is up at https://$domain"
