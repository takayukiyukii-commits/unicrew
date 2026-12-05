#!/bin/sh
# UNICREW の AI 専用の部屋を整える（root で1回。やり直しても同じ結果になる）。
# 前提：/opt/unicrew に room_proxy.py・firewall.sh・check.sh・run.sh・run-inner.sh・selftest.sh・fwd.py・unicrew-room.service・wsl.conf が置いてある。
set -e
export DEBIAN_FRONTEND=noninteractive
step() { echo "STEP $1"; }
# 前回の失敗の記録は消しておく（今回と関係ない「容量不足」を拾って案内しないため）
rm -f /var/log/unicrew-*.log

step users
id -u ai >/dev/null 2>&1 || useradd -m -u 47100 -s /bin/bash ai
id -u unicrew-proxy >/dev/null 2>&1 || useradd -r -u 47101 -s /usr/sbin/nologin unicrew-proxy

step tools
if ! command -v iptables >/dev/null 2>&1; then
  apt-get update -qq >/dev/null 2>&1 || true
  apt-get install -y -qq --no-install-recommends iptables >/var/log/unicrew-apt.log 2>&1
fi
# 関所が部屋自身の番号と出口（PC）を調べるのに使う（社内の行き先に入っていても PC へはつながないため）
if ! command -v ip >/dev/null 2>&1; then
  apt-get update -qq >/dev/null 2>&1 || true
  apt-get install -y -qq --no-install-recommends iproute2 >>/var/log/unicrew-apt.log 2>&1
fi

step node
NODE_VER=v22.12.0
if ! [ -x /opt/node/bin/node ] || [ "$(/opt/node/bin/node -v 2>/dev/null)" != "$NODE_VER" ]; then
  rm -rf /opt/node /opt/node.tar.xz
  curl -fsSL "https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-linux-x64.tar.xz" -o /opt/node.tar.xz
  mkdir -p /opt/node
  tar -xJf /opt/node.tar.xz -C /opt/node --strip-components=1
  rm -f /opt/node.tar.xz
fi
ln -sf /opt/node/bin/node /usr/local/bin/node
ln -sf /opt/node/bin/npm /usr/local/bin/npm
ln -sf /opt/node/bin/npx /usr/local/bin/npx

step ai-tools
/opt/node/bin/npm install -g --no-fund --no-audit @anthropic-ai/claude-code @openai/codex >/var/log/unicrew-npm.log 2>&1
for b in claude codex; do ln -sf "/opt/node/bin/$b" "/usr/local/bin/$b"; done

step guard
chmod 755 /opt/unicrew/*.sh
cp /opt/unicrew/wsl.conf /etc/wsl.conf
cp /opt/unicrew/unicrew-room.service /etc/systemd/system/unicrew-room.service
mkdir -p /var/lib/unicrew/traffic /var/lib/unicrew/sock /work
chown -R unicrew-proxy:unicrew-proxy /var/lib/unicrew/traffic /var/lib/unicrew/sock
chmod 700 /var/lib/unicrew/sock /var/lib/unicrew/traffic
find /var/lib/unicrew/traffic -type f -exec chmod 600 {} +
chmod 755 /opt/unicrew/*.py
chown root:root /opt/unicrew /opt/unicrew/*
command -v unshare >/dev/null && command -v setpriv >/dev/null && command -v ip >/dev/null || { echo "STEP missing-unshare"; exit 1; }
chmod 755 /var/lib/unicrew
[ -f /var/lib/unicrew/egress.json ] || echo '{"mode":"record","allow":[]}' > /var/lib/unicrew/egress.json
chmod 644 /var/lib/unicrew/egress.json
systemctl enable unicrew-room.service >/dev/null 2>&1 || true

step done
echo "8" > /opt/unicrew/VERSION
echo provision-ok
