#!/bin/sh
# 部屋で AI を1本動かす（root で呼ぶ）。仕事ごとに「ファイルの見え方」と「ネットワーク」を分けた空間を作り、
# その仕事の作業フォルダ1つだけを /work/<名前> に開いてから、AI（uid 47100）に権限を落として起動する。
# 使い方: run.sh <Windowsのパス> <名前> <claude|codex|selftest> [引数...]
# 🚨 パスや引数はシェルに通さず、そのまま引数として扱う（wsl.exe -e で渡す）
set -e
[ "$#" -ge 3 ] || { echo "usage"; exit 2; }
WIN="$1"; NAME="$2"; PROG="$3"; shift 3
case "$NAME" in *[!A-Za-z0-9_-]*|"") echo "bad-name"; exit 2;; esac
case "$PROG" in claude|codex|selftest) ;; *) echo "bad-program"; exit 2;; esac
systemctl start unicrew-room.service >/dev/null 2>&1 || true
i=0; until /opt/unicrew/check.sh >/dev/null 2>&1; do i=$((i+1)); [ $i -ge 20 ] && { /opt/unicrew/check.sh; exit 1; }; sleep 0.5; done
exec unshare --mount --propagation private /opt/unicrew/run-inner.sh mount "$WIN" "$NAME" "$PROG" "$@"
