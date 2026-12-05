#!/usr/bin/env python3
"""UNICREW の AI 専用の部屋（WSL）の中で動く、通信の関所。

- 部屋の AI（利用者 ai・uid 47100）は、仕事ごとに作る自分だけのネットワーク（run.sh）の中で動き、
  外への道はこの関所の Unix ソケット（fwd.py が中継）しか無い。万一その外で動いても firewall.sh が関所以外を塞ぐ。
- 関所は PC の中（127.0.0.1・私用の番号）へはつながない（ほかの部屋や PC のサービスを踏み台にさせない）。
- 関所は「いつ・どの AI が・どこへ・どれだけ」を /var/lib/unicrew/traffic/YYYY-MM-DD.jsonl に1行ずつ残す。
  中身（暗号化された本文・URL の道）は見ない。
- 決め方は /var/lib/unicrew/egress.json（UNICREW 本体が書く）：{"mode": "record"|"allowlist"|"off", "allow": [...]}
  ファイルが無いときは「記録だけ」。あるのに読めない・壊れているときは全部止める（守りを黙って緩めない）。
- 標準の道具だけで動く（python3 があれば足りる）。
"""
import asyncio
import ipaddress
import socket
import base64
import datetime
import json
import os
import re
import time

BASE = "/var/lib/unicrew"
SOCK = os.path.join(BASE, "sock", "proxy.sock")
KNOWN_TAGS = ("claude", "codex", "selftest")
CONF = os.path.join(BASE, "egress.json")
LOGDIR = os.path.join(BASE, "traffic")
KEEP_DAYS = 14
JST = datetime.timezone(datetime.timedelta(hours=9))

_conf_cache = {"mtime": None, "mode": "record", "allow": []}


def load_conf():
    try:
        m = os.stat(CONF).st_mtime
    except OSError:
        _conf_cache.update(mtime=None, mode="record", allow=[])
        return _conf_cache
    if m != _conf_cache["mtime"]:
        try:
            with open(CONF, encoding="utf-8") as f:
                d = json.load(f)
            if d.get("mode") not in ("record", "allowlist", "off"):
                raise ValueError("mode")
            allow = [str(x) for x in d.get("allow", []) if isinstance(x, str)]
            _conf_cache.update(mtime=m, mode=d["mode"], allow=allow)
        except Exception:
            # 壊れた決め方で守りを緩めない：何も通さない
            _conf_cache.update(mtime=m, mode="allowlist", allow=[])
    return _conf_cache


def norm(h):
    return h.strip().rstrip(".").lower().strip("[]")


def host_allowed(host, allow):
    host = norm(host)
    for a in allow:
        a = norm(a)
        if a and (host == a or host.endswith("." + a)):
            return True
    return False


def split_host_port(s, default):
    if s.startswith("["):
        h, _, tail = s[1:].partition("]")
        return h, int(tail[1:]) if tail.startswith(":") else default
    if s.count(":") == 1:
        h, p = s.rsplit(":", 1)
        return h, int(p)
    return s, default


_SHARED = ipaddress.ip_network("100.64.0.0/10")


def _inner(a):
    if getattr(a, "ipv4_mapped", None):
        a = a.ipv4_mapped
    # 100.64.0.0/10 は Tailscale などが PC や社内に付ける番号（is_private に入らない）
    if a.version == 4 and a in _SHARED:
        return True
    return a.is_loopback or a.is_private or a.is_link_local or a.is_unspecified or a.is_multicast or a.is_reserved


def literal_inner(host):
    """番号そのもので書かれた、PC の中・私用の行き先か（名前は引かない）"""
    try:
        return _inner(ipaddress.ip_address(norm(host)))
    except ValueError:
        h = norm(host)
        return h == "localhost" or h.endswith(".localhost") or h.endswith(".local") or h.endswith(".internal")


def resolve_outside(host):
    """つないでよい番号を1つ返す。PC の中・私用の番号（127.x・10.x・192.168.x・169.254.x・::1 など）が
    1つでも混ざる・引けないときは None。
    🚨 確かめた番号にそのままつなぐ（もう一度名前を引くと、その間に答えが変わって内側へつながる）。"""
    h = norm(host)
    if h in ("localhost",) or h.endswith(".localhost") or h.endswith(".local") or h.endswith(".internal"):
        return None
    try:
        addrs = [ipaddress.ip_address(h)]
    except ValueError:
        try:
            addrs = [ipaddress.ip_address(i[4][0].split("%")[0]) for i in socket.getaddrinfo(h, None, proto=socket.IPPROTO_TCP)]
        except Exception:
            return None
    if not addrs or any(_inner(a) for a in addrs):
        return None
    v4 = [a for a in addrs if a.version == 4]
    return str((v4 or addrs)[0])


def tag_of(headers):
    v = headers.get("proxy-authorization", "")
    if v.lower().startswith("basic "):
        try:
            name = base64.b64decode(v[6:].strip()).decode("utf-8", "replace").split(":")[0]
            name = name.strip().lower()
            # 名札は決まった名前だけ。ほかの値（秘密かもしれない）は記録に残さない
            if name in KNOWN_TAGS:
                return "room-" + name
        except Exception:
            pass
    return "room-other"


def record(ev):
    if load_conf()["mode"] == "off":
        return
    if time.time() - _last_prune[0] > 3600:
        prune()
    os.makedirs(LOGDIR, exist_ok=True)
    day = datetime.datetime.fromtimestamp(ev["ts"] / 1000, JST).strftime("%Y-%m-%d")
    with open(os.path.join(LOGDIR, day + ".jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps(ev, ensure_ascii=False) + "\n")


_last_prune = [0.0]


def prune():
    _last_prune[0] = time.time()
    try:
        # 名前の日付で決める（更新時刻だと、同じ日に追記が続いた朝の記録が14日を超えて残る）
        # 今日を含めて14日分を残す＝14日前の日付の分から消す。記録の名前（YYYY-MM-DD.jsonl）だけを対象にする
        oldest = datetime.datetime.fromtimestamp(time.time() - KEEP_DAYS * 86400, JST).strftime("%Y-%m-%d") + ".jsonl"
        for n in os.listdir(LOGDIR):
            if re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])\.jsonl", n) and n <= oldest:
                os.remove(os.path.join(LOGDIR, n))
    except OSError:
        pass


async def pipe(r, w, counter, key):
    try:
        while True:
            b = await r.read(65536)
            if not b:
                break
            counter[key] += len(b)
            w.write(b)
            await w.drain()
    except Exception:
        pass
    finally:
        try:
            w.close()
        except Exception:
            pass


async def handle(cr, cw):
    t0 = time.time()
    try:
        raw = await asyncio.wait_for(cr.readuntil(b"\r\n\r\n"), 30)
    except Exception:
        cw.close()
        return
    lines = raw.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ")
    if len(parts) < 2:
        cw.close()
        return
    method, target = parts[0], parts[1]
    version = parts[2] if len(parts) > 2 else "HTTP/1.1"
    headers = {}
    hdr_list = []
    for l in lines[1:]:
        if not l:
            break
        k, _, v = l.partition(":")
        headers[k.strip().lower()] = v.strip()
        hdr_list.append((k.strip(), v.strip()))
    tag = tag_of(headers)
    is_connect = method.upper() == "CONNECT"
    try:
        if is_connect:
            auth = target
            path = ""
        else:
            if not target.startswith("http://"):
                raise ValueError
            rest = target[7:]
            cut = min([i for i in (rest.find("/"), rest.find("?"), rest.find("#")) if i >= 0], default=len(rest))
            auth, tail = rest[:cut], rest[cut:]
            path = tail if tail.startswith("/") else "/" + tail.split("#", 1)[0] if tail else "/"
            auth = auth.rsplit("@", 1)[-1]
        # 宛先は「名前か番号と、ポート」だけ。ほかの文字（? = @ など。秘密が混ざりうる）は記録せずに断る
        if not re.fullmatch(r"[A-Za-z0-9.\-:\[\]_]{1,300}", auth):
            raise ValueError("host")
        host, port = split_host_port(auth, 443 if is_connect else 80)
        if not (0 < port < 65536):
            raise ValueError("port")
    except Exception:
        cw.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
        cw.close()
        return
    host = norm(host)
    ev = {"ts": 0, "tag": tag, "host": host, "port": port, "allowed": True, "sent": 0, "received": 0, "duration_ms": 0}
    conf = load_conf()
    # PC の中・私用の番号は、決め方に関係なく止める（「通す」を押しても通らないので、理由を分けて残す）
    if literal_inner(host):
        msg = "UNICREW: 部屋の AI は PC の中のサービスへはつなげません。\n".encode()
        cw.write(b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(msg) + msg)
        cw.close()
        ev.update(ts=int(time.time() * 1000), allowed=False, note="PC の中への通信なので止めました")
        record(ev)
        return
    # 🚨 許可の照合は名前を引く前に行う（引くだけで、名前に混ぜた中身が外の DNS へ出ていく）
    if conf["mode"] == "allowlist" and not host_allowed(host, conf["allow"]):
        msg = f"UNICREW: {host} への通信は止めています。UNICREW の「ファイル」メニュー →「AIの守り」の一覧で、この行き先を「通す」にすると使えます。\n".encode()
        cw.write(b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(msg) + msg)
        cw.close()
        ev.update(ts=int(time.time() * 1000), allowed=False, note="通してよい行き先に入っていないため止めました")
        record(ev)
        return
    target_ip = await asyncio.get_running_loop().run_in_executor(None, resolve_outside, host)
    if target_ip is None:
        msg = "UNICREW: 部屋の AI は PC の中のサービスや、名前を引けない行き先へはつなげません。\n".encode()
        cw.write(b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(msg) + msg)
        cw.close()
        # 名前が PC の中を指していたか、引けなかった（引けないのは一時的なこともあるので「いつも止める」には数えない）
        ev.update(ts=int(time.time() * 1000), allowed=False, note="名前を引けないか、PC の中を指す行き先なので止めました")
        record(ev)
        return
    try:
        ur, uw = await asyncio.wait_for(asyncio.open_connection(target_ip, port), 15)
    except Exception as e:
        cw.write(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
        cw.close()
        ev.update(ts=int(time.time() * 1000), note="相手につながりませんでした", duration_ms=int((time.time() - t0) * 1000))
        record(ev)
        return
    counter = {"up": 0, "down": 0}
    if is_connect:
        cw.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        await cw.drain()
    else:
        out = f"{method} {path} {version}\r\n"
        for k, v in hdr_list:
            if k.lower() in ("proxy-authorization", "proxy-connection", "connection", "keep-alive"):
                continue
            out += f"{k}: {v}\r\n"
        out += "Connection: close\r\n\r\n"
        uw.write(out.encode("latin-1"))
        counter["up"] += len(out)
    await asyncio.gather(pipe(cr, uw, counter, "up"), pipe(ur, cw, counter, "down"))
    ev.update(ts=int(time.time() * 1000), sent=counter["up"], received=counter["down"], duration_ms=int((time.time() - t0) * 1000))
    record(ev)


async def main():
    # 記録は関所の利用者だけが読める（部屋の AI＝別の仕事から行き先や時刻を読ませない）
    os.umask(0o077)
    os.makedirs(LOGDIR, exist_ok=True)
    prune()
    os.makedirs(os.path.dirname(SOCK), exist_ok=True)
    try:
        os.unlink(SOCK)
    except FileNotFoundError:
        pass
    async def prune_loop():
        # 通信が無い日・記録を切った後でも、古い記録を消す
        while True:
            await asyncio.sleep(3600)
            prune()

    asyncio.get_running_loop().create_task(prune_loop())
    server = await asyncio.start_unix_server(handle, SOCK)
    os.chmod(SOCK, 0o600)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
