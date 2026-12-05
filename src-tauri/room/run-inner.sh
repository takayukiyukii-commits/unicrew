#!/bin/sh
# run.sh が作った空間の中（root）で動く。2段に分ける。
#   mount：ファイルの見え方だけを分けた空間で、作業フォルダ1つを開き、共有の場所を隠す
#          （WSL の drvfs をつなぐ部品はプロセスを分けた空間では親を見失うので、ここで先に済ませる）
#   exec ：ネットワークとプロセスも分けた空間で、関所への管を立て、AI に権限を落として起動する
set -e
PHASE="$1"; WIN="$2"; NAME="$3"; PROG="$4"; shift 4
if [ "$PHASE" = "mount" ]; then
  # 作業フォルダ：この仕事のものだけを開く（ほかの仕事のフォルダはこの空間から見えない）
  mount -t tmpfs -o mode=755 unicrew-work /work
  mkdir -p "/work/$NAME"
  mount -t drvfs "$WIN" "/work/$NAME" -o "metadata,uid=47100,gid=47100,umask=022" 2>/dev/null || { echo "mount-failed"; exit 4; }
  mountpoint -q "/work/$NAME" || { echo "mount-failed"; exit 4; }
  # 共有の場所を隠す：/run（D-Bus・名前引きの窓口など）・ほかの部屋と共有の /mnt/wsl・画面の窓口（WSLg）
  mount -t tmpfs -o mode=755 unicrew-run /run
  mkdir -p /run/user
  for d in /mnt/wsl /mnt/wslg; do if [ -d "$d" ]; then mount -t tmpfs -o mode=755 unicrew-hide "$d"; fi; done
  # 一時の置き場は仕事ごとに別にする（共有のままだと、名前つきの Unix ソケットで別の仕事とつながれる。画面の窓口 /tmp/.X11-unix もこれで消える）
  for d in /tmp /var/tmp /dev/shm; do if [ -d "$d" ]; then mount -t tmpfs -o mode=1777,nosuid,nodev unicrew-tmp "$d"; fi; done
  exec unshare --net --pid --fork --mount-proc /opt/unicrew/run-inner.sh exec "$WIN" "$NAME" "$PROG" "$@"
fi
[ "$PHASE" = "exec" ] || exit 2
# 手元のネットワーク（この空間だけの lo）。外への道は無い
ip link set lo up
# 関所への1本の管：この空間の 127.0.0.1:47180 を、関所の Unix ソケットへつなぐ（関所の利用者で動かす）
setpriv --reuid=47101 --regid=47101 --clear-groups --inh-caps=-all python3 /opt/unicrew/fwd.py &
FWD=$!
trap 'kill $FWD 2>/dev/null' EXIT INT TERM
i=0; until python3 -c "import socket;socket.create_connection(('127.0.0.1',47180),1).close()" 2>/dev/null; do i=$((i+1)); [ $i -ge 40 ] && { echo "fwd-down"; exit 5; }; sleep 0.1; done
cd "/work/$NAME"
P="http://$PROG:x@127.0.0.1:47180"
RUN="$PROG"
[ "$PROG" = "selftest" ] && RUN=/opt/unicrew/selftest.sh
set -- "$RUN" "$@"
# Codex：部屋の中でまだログインしていなければ、先に Codex 自身のログイン（端末にコードを出す方式）を動かす。
# ログイン情報は Codex が部屋の中に持つ。UNICREW は読まない・写さない（AGENTS.md 絶対ルール2）
if [ "$PROG" = "codex" ]; then
  set -- /bin/sh -c 'codex login status >/dev/null 2>&1 || codex login --device-auth || exit 1; exec "$@"' codex "$@"
fi
setpriv --reuid=47100 --regid=47100 --init-groups --inh-caps=-all --no-new-privs \
  env -i HOME=/home/ai USER=ai LOGNAME=ai SHELL=/bin/bash \
  PATH=/usr/local/bin:/opt/node/bin:/usr/bin:/bin \
  TERM="${TERM:-xterm-256color}" COLORTERM=truecolor LANG=C.UTF-8 \
  HTTPS_PROXY="$P" HTTP_PROXY="$P" https_proxy="$P" http_proxy="$P" \
  NO_PROXY=localhost,127.0.0.1,::1 no_proxy=localhost,127.0.0.1,::1 NODE_USE_ENV_PROXY=1 \
  "$@"
