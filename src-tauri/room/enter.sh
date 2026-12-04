#!/bin/sh
# AI を部屋で動かす前に root で呼ぶ。作業フォルダ（Windows のパス）を /work/<名前> に開き、守りが効いているかを確かめる。
# 使い方: enter.sh 'D:\path\to\folder' <名前>
set -e
WIN="$1"; NAME="$2"
case "$NAME" in *[!A-Za-z0-9_-]*|"") echo "bad-name"; exit 2;; esac
systemctl start unicrew-room.service >/dev/null 2>&1 || true
i=0; until /opt/unicrew/check.sh >/dev/null 2>&1; do i=$((i+1)); [ $i -ge 20 ] && { /opt/unicrew/check.sh; exit 1; }; sleep 0.5; done
DIR="/work/$NAME"
mkdir -p "$DIR"
if ! mountpoint -q "$DIR"; then
  mount -t drvfs "$WIN" "$DIR" -o "metadata,uid=47100,gid=47100,umask=022" || { echo "mount-failed"; exit 4; }
fi
echo "ready $DIR"
