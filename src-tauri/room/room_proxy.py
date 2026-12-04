#!/usr/bin/env python3
"""UNICREW の AI 専用の部屋（WSL）の中で動く、通信の関所。

- 部屋の AI（利用者 ai・uid 47100）は、塞ぐ仕組み（firewall.sh）で、この関所（127.0.0.1:47180）以外へ出られない。
- 関所は「いつ・どの AI が・どこへ・どれだけ」を /var/lib/unicrew/traffic/YYYY-MM-DD.jsonl に1行ずつ残す。
  中身（暗号化された本文・URL の道）は見ない。
- 決め方は /var/lib/unicrew/egress.json（UNICREW 本体が書く）：{"mode": "record"|"allowlist"|"off", "allow": [...]}
  ファイルが無い・読めないときは「記録だけ」。
- 標準の道具だけで動く（python3 があれば足りる）。
"""
import asyncio
import base64
import datetime
import json
import os
import re
import time

LISTEN = ("127.0.0.1", 47180)
BASE = "/var/lib/unicrew"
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
            mode = d.get("mode") if d.get("mode") in ("record", "allowlist", "off") else "record"
            allow = [str(x) for x in d.get("allow", []) if isinstance(x, str)]
            _conf_cache.update(mtime=m, mode=mode, allow=allow)
        except Exception:
            _conf_cache.update(mtime=m, mode="record", allow=[])
    return _conf_cache


def norm(h):
    return h.strip().rstrip(".").lower().strip("[]")


def host_allowed(host, allow):
    host = norm(host)
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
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


def tag_of(headers):
    v = headers.get("proxy-authorization", "")
    if v.lower().startswith("basic "):
        try:
            name = base64.b64decode(v[6:].strip()).decode("utf-8", "replace").split(":")[0]
            name = re.sub(r"[^A-Za-z0-9_-]", "", name)[:32].lower()
            if name:
                return "room-" + name
        except Exception:
            pass
    return "room-other"


def record(ev):
    if load_conf()["mode"] == "off":
        return
    os.makedirs(LOGDIR, exist_ok=True)
    day = datetime.datetime.fromtimestamp(ev["ts"] / 1000, JST).strftime("%Y-%m-%d")
    with open(os.path.join(LOGDIR, day + ".jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps(ev, ensure_ascii=False) + "\n")


def prune():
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
            auth, slash, p = rest.partition("/")
            path = "/" + p if slash else "/"
            host, port = split_host_port(auth.rsplit("@", 1)[-1], 80)
    except Exception:
        cw.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
        cw.close()
        return
    host = norm(host)
    ev = {"ts": 0, "tag": tag, "host": host, "port": port, "allowed": True, "sent": 0, "received": 0, "duration_ms": 0}
    conf = load_conf()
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
    server = await asyncio.start_server(handle, *LISTEN)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
