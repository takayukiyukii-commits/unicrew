#!/bin/sh
# 塞ぐ仕組みと関所が両方効いているかを確かめる。どちらか欠けたら 1 を返す（AI を起動しない）。
iptables -C OUTPUT -m owner --uid-owner 47100 -j UNICREW-AI 2>/dev/null || { echo "firewall-missing"; exit 1; }
ip6tables -C OUTPUT -m owner --uid-owner 47100 -j UNICREW-AI 2>/dev/null || { echo "firewall6-missing"; exit 1; }
iptables -C UNICREW-AI -j REJECT 2>/dev/null || { echo "firewall-open"; exit 1; }
python3 - <<'PY' || { echo "proxy-down"; exit 1; }
import socket
s = socket.create_connection(("127.0.0.1", 47180), 3)
s.close()
PY
echo ready
