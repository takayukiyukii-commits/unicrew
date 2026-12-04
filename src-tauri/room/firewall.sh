#!/bin/sh
# UNICREW の AI 専用の部屋：AI（uid 47100）は、手元（lo）以外へ直接出られないようにする。
# 外へ出るのは関所（127.0.0.1:47180・uid 47101）を通したときだけになる。
# 🚨 WSL2 の部屋どうしは通信の仕組みを共有している＝塞ぐのは uid 47100 だけ（ほかの Linux の利用者には触れない）。
set -e
AI_UID=47100
for T in iptables ip6tables; do
  command -v "$T" >/dev/null 2>&1 || { echo "no $T" >&2; exit 3; }
  "$T" -N UNICREW-AI 2>/dev/null || "$T" -F UNICREW-AI
  while "$T" -D OUTPUT -m owner --uid-owner "$AI_UID" -j UNICREW-AI 2>/dev/null; do :; done
  # 名前引き（DNS）も関所に任せる＝AI からは 53 番を使わせない（名前引きに見せかけて外へ出す道を塞ぐ）
  "$T" -A UNICREW-AI -p udp --dport 53 -j REJECT
  "$T" -A UNICREW-AI -p tcp --dport 53 -j REJECT
  "$T" -A UNICREW-AI -o lo -j ACCEPT
  "$T" -A UNICREW-AI -j REJECT
  "$T" -I OUTPUT 1 -m owner --uid-owner "$AI_UID" -j UNICREW-AI
done
echo firewall-ok
