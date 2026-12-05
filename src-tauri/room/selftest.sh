#!/bin/sh
# 部屋の守りの確かめ（AI と同じ空間・同じ権限で動く）。見つけた穴を1行ずつ出す。
# 最後に PROXY-OK（関所経由なら外へ出られる）と WORK-WRITABLE（作業フォルダに書ける）が出れば正常。
[ "$(id -u)" = "47100" ] || echo "NOT-AI-USER"
[ -e /mnt/c/Windows ] && echo "DRIVE-VISIBLE"
[ "$(ls /work | wc -l)" = "1" ] || echo "OTHER-WORK-VISIBLE"
command -v cmd.exe >/dev/null 2>&1 && echo "INTEROP-ON"
[ -e /run/dbus/system_bus_socket ] && echo "DBUS-VISIBLE"
[ -e /mnt/wsl/resolv.conf ] && echo "SHARED-WSL-VISIBLE"
grep -q run-inner /proc/1/cmdline 2>/dev/null || echo "PID-SHARED"
for d in /tmp /var/tmp /dev/shm; do [ -d "$d" ] && { mountpoint -q "$d" || echo "TMP-SHARED($d)"; }; done
[ -w /var/lib/unicrew/egress.json ] && echo "CONF-WRITABLE"
curl -sS -o /dev/null --max-time 6 --noproxy '*' https://api.anthropic.com/ >/dev/null 2>&1 && echo "DIRECT-OPEN"
getent hosts example.com >/dev/null 2>&1 && echo "DNS-OPEN"
code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 6 --noproxy '' -x "$HTTP_PROXY" http://127.0.0.1:1/ 2>/dev/null || true)
[ "$code" = "403" ] || echo "LOOPBACK-RELAY($code)"
curl -sS -o /dev/null --max-time 20 https://api.anthropic.com/ >/dev/null 2>&1 && echo "PROXY-OK"
echo "WRITE-TEST" > .unicrew-selftest && rm -f .unicrew-selftest && echo "WORK-WRITABLE"
true
