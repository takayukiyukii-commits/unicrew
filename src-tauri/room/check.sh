#!/bin/sh
# 塞ぐ規則と関所が、決めたとおりの形で効いているかを確かめる。違えば 1（AI を起動しない）。
want='-N UNICREW-AI
-A UNICREW-AI -p udp -m udp --dport 53 -j REJECT --reject-with icmp-port-unreachable
-A UNICREW-AI -p tcp -m tcp --dport 53 -j REJECT --reject-with icmp-port-unreachable
-A UNICREW-AI -o lo -p tcp -m tcp --dport 47180 -j ACCEPT
-A UNICREW-AI -j REJECT --reject-with icmp-port-unreachable'
want6='-N UNICREW-AI
-A UNICREW-AI -j REJECT --reject-with icmp6-port-unreachable'
[ "$(iptables -S UNICREW-AI 2>/dev/null)" = "$want" ] || { echo "firewall-changed"; exit 1; }
[ "$(ip6tables -S UNICREW-AI 2>/dev/null)" = "$want6" ] || { echo "firewall6-changed"; exit 1; }
[ "$(iptables -S OUTPUT 2>/dev/null | sed -n 2p)" = "-A OUTPUT -m owner --uid-owner 47100 -j UNICREW-AI" ] || { echo "firewall-jump-missing"; exit 1; }
[ "$(ip6tables -S OUTPUT 2>/dev/null | sed -n 2p)" = "-A OUTPUT -m owner --uid-owner 47100 -j UNICREW-AI" ] || { echo "firewall6-jump-missing"; exit 1; }
[ -S /var/lib/unicrew/sock/proxy.sock ] || { echo "proxy-down"; exit 1; }
python3 -c "import socket;s=socket.socket(socket.AF_UNIX);s.settimeout(3);s.connect('/var/lib/unicrew/sock/proxy.sock');s.close()" 2>/dev/null || { echo "proxy-down"; exit 1; }
echo ready
