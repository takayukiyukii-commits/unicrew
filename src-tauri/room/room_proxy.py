#!/usr/bin/env python3
"""UNICREW の AI 専用の部屋（WSL）の中で動く、通信の関所。

- 部屋の AI（利用者 ai・uid 47100）は、仕事ごとに作る自分だけのネットワーク（run.sh）の中で動き、
  外への道はこの関所の Unix ソケット（fwd.py が中継）しか無い。万一その外で動いても firewall.sh が関所以外を塞ぐ。
- 関所は PC の中（127.0.0.1・169.254.x・PC 自身の番号）へはつながない（ほかの部屋や PC のサービスを踏み台にさせない）。
- 社内の番号（10.x・172.16〜31.x・192.168.x・100.64〜127.x・fc00::/7）へも、最初はつながない。
  利用者が「社内の行き先」（lan）に足した名前・番号・範囲だけを通す（2026-12-05 引継ぎの残り7）。
- 関所は「いつ・どの AI が・どこへ・どれだけ」を /var/lib/unicrew/traffic/YYYY-MM-DD.jsonl に1行ずつ残す。
  中身（暗号化された本文・URL の道）は見ない。
- 決め方は /var/lib/unicrew/egress.json（UNICREW 本体が書く）：
  {"mode": "record"|"allowlist"|"off", "allow": [...], "lan": [社内の行き先], "pc_addrs": [PC の番号]}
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
import subprocess
import time

BASE = "/var/lib/unicrew"
SOCK = os.path.join(BASE, "sock", "proxy.sock")
KNOWN_TAGS = ("claude", "codex", "selftest")
CONF = os.path.join(BASE, "egress.json")
LOGDIR = os.path.join(BASE, "traffic")
KEEP_DAYS = 14
JST = datetime.timezone(datetime.timedelta(hours=9))

_conf_cache = {"mtime": None, "mode": "record", "allow": [], "lan": [], "pc_addrs": set()}

# 記録に残す理由（UNICREW 本体が同じ文で見分ける＝egress.rs。記録の文なので訳さない）
NOTE_PC = "PC の中への通信なので止めました"
NOTE_LAN = "社内の番号なので止めました"
NOTE_UNRESOLVED = "名前を引けなかったので止めました"


def _lan_entries(xs):
    """社内の行き先をそろえる。読めないもの・社内の番号でないもの・広すぎる範囲は捨てる（守りを黙って緩めない）"""
    out = []
    for x in xs:
        if not isinstance(x, str):
            continue
        x = norm(x)
        try:
            if "/" in x:
                n = ipaddress.ip_network(x, strict=False)
                if n.prefixlen < (16 if n.version == 4 else 48) or not _lanable(n.network_address) or not _lanable(n.broadcast_address):
                    continue
                out.append(n)
                continue
            a = ipaddress.ip_address(x)
            if _lanable(a):
                out.append(a)
            continue
        except ValueError:
            pass
        if re.fullmatch(r"[a-z0-9.\-]{1,253}", x) and "." in x and not x.startswith(".") and ".." not in x \
                and x != "localhost" and not x.endswith(".localhost"):
            out.append(x)
    return out


def load_conf():
    try:
        m = os.stat(CONF).st_mtime
    except OSError:
        _conf_cache.update(mtime=None, mode="record", allow=[], lan=[], pc_addrs=set())
        return _conf_cache
    if m != _conf_cache["mtime"]:
        try:
            with open(CONF, encoding="utf-8") as f:
                d = json.load(f)
            if d.get("mode") not in ("record", "allowlist", "off"):
                raise ValueError("mode")
            allow = [str(x) for x in d.get("allow", []) if isinstance(x, str)]
            lan = _lan_entries(d.get("lan", []) or [])
            pcs = set()
            for x in d.get("pc_addrs", []) or []:
                try:
                    pcs.add(_plain(ipaddress.ip_address(str(x).split("%")[0])))
                except ValueError:
                    pass
            _conf_cache.update(mtime=m, mode=d["mode"], allow=allow, lan=lan, pc_addrs=pcs)
        except Exception:
            # 壊れた決め方で守りを緩めない：何も通さない
            _conf_cache.update(mtime=m, mode="allowlist", allow=[], lan=[], pc_addrs=set())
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
# 社内の行き先に足してよい範囲（利用者が足したときだけ通す）
_LANABLE = [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "fc00::/7")]


def _plain(a):
    m = getattr(a, "ipv4_mapped", None)
    return m if m else a


def _lanable(a):
    a = _plain(a)
    return any(a.version == n.version and a in n for n in _LANABLE)


def _inner(a):
    """外ではない番号か（PC の中・社内・そのほかの特別な番号）"""
    a = _plain(a)
    # 100.64.0.0/10 は Tailscale などが PC や社内に付ける番号（is_private に入らない）
    if a.version == 4 and a in _SHARED:
        return True
    return a.is_loopback or a.is_private or a.is_link_local or a.is_unspecified or a.is_multicast or a.is_reserved


_own_cache = {"at": 0.0, "addrs": set(), "complete": False}


def own_addrs():
    """部屋自身の番号と、部屋から見た PC（出口）の番号。社内の行き先に入っていても、ここへはつながない。
    WSL の作りによっては部屋の番号＝PC の番号になる（ミラー）・出口＝PC（NAT）なので、両方を止める。30秒ごとに取り直す"""
    if time.time() - _own_cache["at"] < 30:
        return _own_cache["addrs"]
    found = set()
    # 部屋自身の番号（addr）と出口（IPv4 の route の gateway）の両方が取れたときだけ「調べられた」とする。
    # 片方だけ取れて出口が分からないと、出口（＝PC）を社内の行き先として通してしまう（監査 第3回 HIGH）
    addr_ok = False
    gateway_ok = False
    for args in (["ip", "-j", "addr"], ["ip", "-j", "route"], ["ip", "-j", "-6", "route"]):
        try:
            out = subprocess.run(args, capture_output=True, text=True, timeout=3).stdout
            items = json.loads(out or "[]")
            for item in items:
                for x in item.get("addr_info", []) or []:
                    found.add(x.get("local"))
                    if args[2] == "addr" and x.get("local"):
                        addr_ok = True
                found.add(item.get("gateway"))
                found.add(item.get("prefsrc"))
                # 出口は既定の経路（default）の gateway だけを数える。別の宛先向けの gateway だけでは「調べられた」にしない（監査 第5回 HIGH）
                if args[2] == "route" and item.get("dst") == "default" and item.get("gateway"):
                    gateway_ok = True
        except Exception:
            pass
    addrs = set()
    for x in found:
        try:
            addrs.add(_plain(ipaddress.ip_address(str(x).split("%")[0])))
        except ValueError:
            pass
    _own_cache.update(at=time.time(), addrs=addrs, complete=addr_ok and gateway_ok)
    return addrs


def classify(a, conf):
    """番号の種類：'pc'＝いつも止める（PC の中・特別な番号）／'lan'＝社内の番号（足していれば通す）／'out'＝外"""
    a = _plain(a)
    mine = own_addrs()
    if a in conf["pc_addrs"] or a in mine:
        return "pc"
    if _lanable(a):
        # 部屋自身と出口の番号を調べられなかったときは、社内の番号を全部止める（出口＝PC かどうか分からないため）
        return "lan" if mine and _own_cache.get("complete") else "pc"
    if _inner(a):
        return "pc"
    return "out"


def lan_name_listed(host, lan):
    h = norm(host)
    return any(isinstance(e, str) and (h == e or h.endswith("." + e)) for e in lan)


def lan_permits(host, a, lan):
    """社内の番号 a へ、行き先 host としてつないでよいか（利用者が足した名前・番号・範囲に当たるか）"""
    a = _plain(a)
    for e in lan:
        if isinstance(e, str):
            if lan_name_listed(host, [e]):
                return True
        elif isinstance(e, (ipaddress.IPv4Network, ipaddress.IPv6Network)):
            if a.version == e.version and a in e:
                return True
        elif a == e:
            return True
    return False


def _special_name(h):
    return h == "localhost" or h.endswith(".localhost")


def _internal_name(h):
    return h.endswith(".local") or h.endswith(".internal")


def literal_block(host, conf):
    """名前を引かずに分かる、止める理由（無ければ None）"""
    h = norm(host)
    if _special_name(h):
        return "pc"
    try:
        a = ipaddress.ip_address(h)
    except ValueError:
        # 社内でしか使わない名前（.local・.internal）は、社内の行き先に足した名前だけ
        if _internal_name(h) and not lan_name_listed(h, conf["lan"]):
            return "lan"
        return None
    c = classify(a, conf)
    if c == "pc":
        return "pc"
    if c == "lan" and not lan_permits(h, a, conf["lan"]):
        return "lan"
    return None


def literal_inner(host):
    """番号そのもので書かれた、外ではない行き先か（名前は引かない・試験の互換用）"""
    try:
        return _inner(ipaddress.ip_address(norm(host)))
    except ValueError:
        h = norm(host)
        return _special_name(h) or _internal_name(h)


def resolve_target(host, conf):
    """つないでよい番号を1つと、止める理由を返す：(番号, None) か (None, 'pc'|'lan'|'unresolved')。
    PC の中の番号が1つでも混ざれば 'pc'、足していない社内の番号が混ざれば 'lan'。
    🚨 確かめた番号にそのままつなぐ（もう一度名前を引くと、その間に答えが変わって内側へつながる）。"""
    h = norm(host)
    if _special_name(h):
        return None, "pc"
    try:
        addrs = [ipaddress.ip_address(h)]
    except ValueError:
        try:
            addrs = [ipaddress.ip_address(i[4][0].split("%")[0]) for i in socket.getaddrinfo(h, None, proto=socket.IPPROTO_TCP)]
        except Exception:
            return None, "unresolved"
    if not addrs:
        return None, "unresolved"
    kinds = [classify(a, conf) for a in addrs]
    if "pc" in kinds:
        return None, "pc"
    if any(k == "lan" and not lan_permits(h, a, conf["lan"]) for k, a in zip(kinds, addrs)):
        return None, "lan"
    v4 = [a for a in addrs if a.version == 4]
    return str((v4 or addrs)[0]), None


def resolve_outside(host):
    """互換：社内の行き先なしで、外の番号だけを返す（無ければ None）"""
    ip, _ = resolve_target(host, {"lan": [], "pc_addrs": set()})
    return ip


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


def _lan_literal_listed(host, lan):
    try:
        a = ipaddress.ip_address(norm(host))
    except ValueError:
        return False
    return _lanable(a) and lan_permits(host, a, lan)


def _msg(ja, en):
    # AI が読んで利用者に伝える文。どちらの言語の利用者にも伝わるよう、日本語と英語を両方書く
    return lambda host: f"UNICREW: {ja.format(host=host)}\nUNICREW: {en.format(host=host)}\n".encode()


BODY = {
    "pc": _msg("部屋の AI は PC の中のサービスへはつなげません（{host}）。", "AI in the room can't connect to services on your PC ({host})."),
    "lan": _msg(
        "{host} は社内の番号なので止めています。使うときは、UNICREW の「ファイル」メニュー →「AIの守り」の「社内の行き先」に足してください。",
        "{host} is an internal address, so it is blocked. To use it, add it under \"Internal destinations\" in UNICREW: File > AI safety.",
    ),
    "list": _msg(
        "{host} への通信は止めています。UNICREW の「ファイル」メニュー →「AIの守り」の一覧で、この行き先を「通す」にすると使えます。",
        "Connections to {host} are blocked. Allow this destination in UNICREW under File > AI safety.",
    ),
    "unresolved": _msg("{host} の名前を引けませんでした。名前が正しいか、ネットにつながっているか確かめてください。", "Couldn't look up {host}. Check the name and your internet connection."),
}
NOTES = {"pc": NOTE_PC, "lan": NOTE_LAN, "list": "通してよい行き先に入っていないため止めました", "unresolved": NOTE_UNRESOLVED}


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
    def refuse(why):
        cw.write(b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(BODY[why](host)) + BODY[why](host))
        cw.close()
        ev.update(ts=int(time.time() * 1000), allowed=False, note=NOTES[why])
        record(ev)

    # PC の中・特別な番号は、決め方に関係なく止める（「通す」を押しても通らないので、理由を分けて残す）。
    # 足していない社内の番号も止める（「社内の行き先」に足すと通る）
    why = literal_block(host, conf)
    if why:
        refuse(why)
        return
    # 🚨 許可の照合は名前を引く前に行う（引くだけで、名前に混ぜた中身が外の DNS へ出ていく）。
    # 社内の行き先に足した名前・番号は、利用者がはっきり選んだものなので、通してよい一覧に入っているとみなす
    if conf["mode"] == "allowlist" and not host_allowed(host, conf["allow"]) and not lan_name_listed(host, conf["lan"]) \
            and not _lan_literal_listed(host, conf["lan"]):
        refuse("list")
        return
    target_ip, why = await asyncio.get_running_loop().run_in_executor(None, resolve_target, host, conf)
    if target_ip is None:
        # 引けないのは一時的なこともあるので「いつも止める」には数えない
        refuse(why)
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
