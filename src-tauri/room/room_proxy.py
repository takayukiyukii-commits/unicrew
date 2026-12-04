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


def inner_address(host):
    """PC の中・私用の番号（127.x・10.x・192.168.x・169.254.x・::1 など）なら True。名前なら引いて確かめる。"""
    h = norm(host)
    if h in ("localhost",) or h.endswith(".localhost") or h.endswith(".local") or h.endswith(".internal"):
        return True
    try:
        addrs = [ipaddress.ip_address(h)]
    except ValueError:
        try:
            addrs = [ipaddress.ip_address(i[4][0].split("%")[0]) for i in socket.getaddrinfo(h, None)]
        except Exception:
            return False
    return any(a.is_loopback or a.is_private or a.is_link_local or a.is_unspecified or a.is_multicast or a.is_reserved for a in addrs)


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
        cut = time.time() - KEEP_DAYS * 86400
        for n in os.listdir(LOGDIR):
            p = os.path.join(LOGDIR, n)
            if n.endswith(".jsonl") and os.stat(p).st_mtime < cut:
                os.remove(p)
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
            host, port = split_host_port(target, 443)
            path = ""
        else:
            if not target.startswith("http://"):
                raise ValueError
            rest = target[7:]
            cut = min([i for i in (rest.find("/"), rest.find("?"), rest.find("#")) if i >= 0], default=len(rest))
            auth, tail = rest[:cut], rest[cut:]
            path = tail if tail.startswith("/") else "/" + tail.split("#", 1)[0] if tail else "/"
            host, port = split_host_port(auth.rsplit("@", 1)[-1], 80)
            if not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]+", auth.rsplit("@", 1)[-1]):
                raise ValueError("host")
    except Exception:
        cw.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
        cw.close()
        return
    host = norm(host)
    ev = {"ts": 0, "tag": tag, "host": host, "port": port, "allowed": True, "sent": 0, "received": 0, "duration_ms": 0}
    conf = load_conf()
    if await asyncio.get_running_loop().run_in_executor(None, inner_address, host):
        msg = "UNICREW: 部屋の AI は PC の中のサービスへはつなげません。\n".encode()
        cw.write(b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(msg) + msg)
        cw.close()
        ev.update(ts=int(time.time() * 1000), allowed=False, note="PC の中への通信なので止めました")
        record(ev)
        return
    if conf["mode"] == "allowlist" and not host_allowed(host, conf["allow"]):
        msg = f"UNICREW: {host} への通信は止めています。UNICREW の「AIの通信」で、この行き先を「通す」にすると使えます。\n".encode()
        cw.write(b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(msg) + msg)
        cw.close()
        ev.update(ts=int(time.time() * 1000), allowed=False, note="通してよい行き先に入っていないため止めました")
        record(ev)
        return
    try:
        ur, uw = await asyncio.wait_for(asyncio.open_connection(host, port), 15)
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
    os.makedirs(LOGDIR, exist_ok=True)
    prune()
    os.makedirs(os.path.dirname(SOCK), exist_ok=True)
    try:
        os.unlink(SOCK)
    except FileNotFoundError:
        pass
    server = await asyncio.start_unix_server(handle, SOCK)
    os.chmod(SOCK, 0o600)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
