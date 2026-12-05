"""部屋の関所（room_proxy.py）の「どこへつないでよいか」の決まりの試験（2026-12-05 引継ぎの残り7・社内の行き先）。

部屋（WSL）が無くても動く。名前引きと部屋の番号は差し替える。
動かし方：python src-tauri/room/tests/test_room_proxy.py
"""
import ipaddress
import os
import socket
import sys
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import room_proxy as rp  # noqa: E402

PC = "192.168.1.5"  # この PC の番号（UNICREW 本体が渡す）
ROOM_GW = "172.24.16.1"  # 部屋から見た出口（WSL の NAT では PC）


def conf(lan=(), mode="record", allow=()):
    return {
        "mode": mode,
        "allow": list(allow),
        "lan": rp._lan_entries(list(lan)),
        "pc_addrs": {ipaddress.ip_address(PC)},
    }


class Rules(unittest.TestCase):
    def setUp(self):
        self._gai = socket.getaddrinfo
        self.dns = {}

        def fake(host, *_a, **_k):
            if host not in self.dns:
                raise socket.gaierror("no name")
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0)) for ip in self.dns[host]]

        socket.getaddrinfo = fake
        rp._own_cache.update(at=time.time() + 3600, addrs={ipaddress.ip_address(ROOM_GW), ipaddress.ip_address("172.24.20.7")}, complete=True)

    def tearDown(self):
        socket.getaddrinfo = self._gai

    def test_internal_blocked_until_added(self):
        c = conf()
        self.assertEqual(rp.literal_block("10.0.5.20", c), "lan")
        self.assertEqual(rp.resolve_target("10.0.5.20", c), (None, "lan"))
        self.dns["git.corp.example"] = ["10.0.5.20"]
        self.assertIsNone(rp.literal_block("git.corp.example", c))
        self.assertEqual(rp.resolve_target("git.corp.example", c), (None, "lan"))

    def test_added_address_range_and_name_pass(self):
        self.dns["git.corp.example"] = ["10.0.5.20"]
        self.dns["wiki.corp.example"] = ["10.0.9.9"]
        by_ip = conf(lan=["10.0.5.20"])
        self.assertIsNone(rp.literal_block("10.0.5.20", by_ip))
        self.assertEqual(rp.resolve_target("10.0.5.20", by_ip), ("10.0.5.20", None))
        self.assertEqual(rp.resolve_target("git.corp.example", by_ip), ("10.0.5.20", None))
        self.assertEqual(rp.resolve_target("10.0.5.21", by_ip), (None, "lan"))
        by_range = conf(lan=["10.0.5.0/24"])
        self.assertEqual(rp.resolve_target("10.0.5.99", by_range), ("10.0.5.99", None))
        self.assertEqual(rp.resolve_target("wiki.corp.example", by_range), (None, "lan"))
        by_name = conf(lan=["corp.example"])
        self.assertEqual(rp.resolve_target("wiki.corp.example", by_name), ("10.0.9.9", None))
        self.assertEqual(rp.resolve_target("10.0.9.9", by_name), (None, "lan"), "名前で足したときは、番号で直接は通さない")

    def test_pc_itself_and_special_never_pass_even_if_added(self):
        c = conf(lan=["192.168.1.0/24", "172.24.0.0/16", "pc.corp.example"])
        self.assertEqual(rp.literal_block(PC, c), "pc", "PC 自身の番号は足しても通さない")
        self.assertEqual(rp.literal_block(ROOM_GW, c), "pc", "部屋の出口（NAT の PC）は足しても通さない")
        self.assertEqual(rp.literal_block("172.24.20.7", c), "pc", "部屋自身の番号")
        self.assertIsNone(rp.literal_block("192.168.1.6", c))
        for h in ["127.0.0.1", "169.254.169.254", "localhost", "a.localhost", "::1", "0.0.0.0", "224.0.0.1"]:
            self.assertEqual(rp.literal_block(h, c), "pc", h)
        self.dns["pc.corp.example"] = [PC]
        self.assertEqual(rp.resolve_target("pc.corp.example", c), (None, "pc"), "名前が PC を指したら止める")
        self.dns["rebind.corp.example"] = ["127.0.0.1"]
        self.assertEqual(rp.resolve_target("rebind.corp.example", conf(lan=["corp.example"])), (None, "pc"))

    def test_internal_blocked_when_own_addrs_unknown(self):
        """ip コマンドが失敗して部屋自身・出口の番号が分からないときは、足してあっても社内へつながない（監査 第1回 HIGH）"""
        rp._own_cache.update(at=time.time() + 3600, addrs=set(), complete=False)
        c = conf(lan=["172.24.0.0/16", "10.0.5.20"])
        self.assertEqual(rp.literal_block("172.24.16.1", c), "pc")
        self.assertEqual(rp.literal_block("10.0.5.20", c), "pc")
        self.assertEqual(rp.resolve_target("93.184.216.34", c), ("93.184.216.34", None), "外へは今までどおり")

    def test_internal_blocked_when_gateway_unknown(self):
        """部屋の番号は取れたが出口（route）が取れないときも、社内へつながない（監査 第3回 HIGH）"""
        calls = {"addr": '[{"addr_info":[{"local":"127.0.0.1"},{"local":"172.24.20.7"}]}]', "route": None}
        def fake_run(args, **kw):
            class R: pass
            r = R()
            if args[2] == "addr":
                r.stdout = calls["addr"]
            else:
                raise OSError("route failed")
            return r
        old = rp.subprocess.run
        rp.subprocess.run = fake_run
        try:
            rp._own_cache.update(at=0.0, addrs=set(), complete=False)
            c = conf(lan=["172.24.0.0/16"])
            self.assertEqual(rp.literal_block("172.24.16.1", c), "pc", "出口が分からないので社内の範囲でも止める")
            self.assertFalse(rp._own_cache["complete"])
        finally:
            rp.subprocess.run = old
        # default 以外の経路の gateway だけでは、出口を調べられたことにしない（監査 第5回 HIGH）
        def side_run(args, **kw):
            class R: pass
            r = R()
            r.stdout = calls["addr"] if args[2] == "addr" else ('[{"dst":"10.0.0.0/8","gateway":"172.24.16.254"},{"dst":"172.24.16.0/20","prefsrc":"172.24.20.7"}]' if "-6" not in args else "[]")
            return r
        rp.subprocess.run = side_run
        try:
            rp._own_cache.update(at=0.0, addrs=set(), complete=False)
            c = conf(lan=["172.24.0.0/16"])
            self.assertEqual(rp.literal_block("172.24.16.1", c), "pc", "default が無いので社内の範囲でも止める")
        finally:
            rp.subprocess.run = old
        # 両方取れれば、足した社内の番号は通る
        def ok_run(args, **kw):
            class R: pass
            r = R()
            r.stdout = calls["addr"] if args[2] == "addr" else ('[{"dst":"default","gateway":"172.24.16.1"}]' if "-6" not in args else "[]")
            return r
        rp.subprocess.run = ok_run
        try:
            rp._own_cache.update(at=0.0, addrs=set(), complete=False)
            c = conf(lan=["172.24.0.0/16"])
            self.assertEqual(rp.literal_block("172.24.16.1", c), "pc", "出口そのものはいつも止める")
            self.assertIsNone(rp.literal_block("172.24.30.9", c), "社内の別の番号は通る")
        finally:
            rp.subprocess.run = old
            rp._own_cache.update(at=time.time() + 3600, addrs={ipaddress.ip_address(ROOM_GW), ipaddress.ip_address("172.24.20.7")}, complete=True)

    def test_mixed_answers(self):
        self.dns["mixed.example"] = ["93.184.216.34", "10.0.5.20"]
        self.assertEqual(rp.resolve_target("mixed.example", conf()), (None, "lan"), "足していない社内の番号が1つでも混ざれば止める")
        self.assertEqual(rp.resolve_target("mixed.example", conf(lan=["10.0.5.20"])), ("93.184.216.34", None))
        self.dns["out.example"] = ["93.184.216.34"]
        self.assertEqual(rp.resolve_target("out.example", conf()), ("93.184.216.34", None))
        self.assertEqual(rp.resolve_target("nothing.example", conf()), (None, "unresolved"))

    def test_internal_names(self):
        self.assertEqual(rp.literal_block("printer.local", conf()), "lan")
        self.assertIsNone(rp.literal_block("printer.local", conf(lan=["printer.local"])))
        self.assertEqual(rp.literal_block("x.internal", conf()), "lan")

    def test_bad_lan_entries_are_dropped(self):
        got = rp._lan_entries(["10.0.0.0/8", "8.8.8.8", "127.0.0.1", "169.254.0.0/16", "localhost", "x", "", 5, "fd00::/40", "10.1.0.0/16", "Git.Corp.Example."])
        self.assertEqual([str(x) for x in got], ["10.1.0.0/16", "git.corp.example"])

    def test_allowlist_counts_lan_entries_as_listed(self):
        c = conf(lan=["git.corp.example", "10.0.5.20"], mode="allowlist")
        self.assertTrue(rp.lan_name_listed("git.corp.example", c["lan"]))
        self.assertTrue(rp._lan_literal_listed("10.0.5.20", c["lan"]))
        self.assertFalse(rp._lan_literal_listed("10.0.5.21", c["lan"]))
        self.assertFalse(rp._lan_literal_listed("93.184.216.34", conf(lan=["93.184.216.0/24"])["lan"]))

    def test_messages_have_both_languages(self):
        for k in ("pc", "lan", "list", "unresolved"):
            b = rp.BODY[k]("x.example").decode()
            self.assertIn("UNICREW:", b)
            self.assertTrue(any("぀" <= ch <= "ヿ" for ch in b), k)
            self.assertRegex(b, r"[A-Za-z]{4,} ", k)
        self.assertEqual(rp.NOTES["lan"], "社内の番号なので止めました", "egress.rs の LAN_NOTE と同じ文")


if __name__ == "__main__":
    unittest.main(verbosity=1)
