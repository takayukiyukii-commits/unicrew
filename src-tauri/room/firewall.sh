#!/bin/sh
# UNICREW の AI 専用の部屋：AI（uid 47100）がこの部屋の外側のネットワークに出た場合の二重の守り。
# 通常 AI は run.sh が作る自分だけのネットワークの中で動き、外へは関所の管しか持たない。
# 万一その外で動いても、関所の口（lo の 47180）以外へは出られないようにする。
# 🚨 WSL2 の部屋どうしは通信の仕組みを共有している＝塞ぐのは uid 47100 だけ（ほかの Linux の利用者には触れない）。
set -e
AI_UID=47100
for T in iptables ip6tables; do
  command -v "$T" >/dev/null 2>&1 || { echo "no $T" >&2; exit 3; }
  "$T" -N UNICREW-AI 2>/dev/null || "$T" -F UNICREW-AI
  while "$T" -D OUTPUT -m owner --uid-owner "$AI_UID" -j UNICREW-AI 2>/dev/null; do :; done
done
iptables -A UNICREW-AI -p udp --dport 53 -j REJECT
iptables -A UNICREW-AI -p tcp --dport 53 -j REJECT
iptables -A UNICREW-AI -o lo -p tcp --dport 47180 -j ACCEPT
iptables -A UNICREW-AI -j REJECT
ip6tables -A UNICREW-AI -j REJECT
iptables -I OUTPUT 1 -m owner --uid-owner "$AI_UID" -j UNICREW-AI
ip6tables -I OUTPUT 1 -m owner --uid-owner "$AI_UID" -j UNICREW-AI
echo firewall-ok
