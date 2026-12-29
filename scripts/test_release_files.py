"""配る OS の決め方と、配布物の検査の検査。外部アクセス・ビルド・公開は行わない。"""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

import release_draft
import release_scope
import verify_release_files as files

ROOT = Path(__file__).resolve().parents[1]
REPO = "owner/app"
WINDOWS = {"UNICREW_2.0.0_x64-setup.exe", "UNICREW_2.0.0_x64_ja-JP.msi",
           "UNICREW_2.0.0_x64-setup.exe.sig", "UNICREW_2.0.0_x64_ja-JP.msi.sig", "latest.json"}
MAC = "UNICREW_2.0.0_universal.dmg"


@contextmanager
def scope(value):
    """配る OS の一覧だけを差し替える。文字列はそのまま、None はファイルなし。"""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "scope.json"
        if value is not None:
            path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf8")
        with patch.object(release_scope, "FILE", path):
            yield


ONLY = {"windows_only": {"2.0.0": "1.9.0"}}


def meta(names, **changes):
    return dict(tag_name="v2.0.0", draft=True, published_at=None, prerelease=False,
                assets=[dict(id=i, name=n, state="uploaded", size=1, digest="sha256:" + "a" * 64)
                        for i, n in enumerate(sorted(names), 1)], **changes)


def feed(version="2.0.0", **changes):
    platforms, _ = files.layout(version)
    rows = {p: dict(url=f"https://github.com/{REPO}/releases/latest/download/{f}", signature="署名" + f)
            for p, f in platforms.items()}
    return dict(version=version, platforms={**rows, **changes})


class Scope(unittest.TestCase):
    def test_which_systems(self):
        with scope(None):
            self.assertIsNone(release_scope.others("2.0.0"))
        with scope(ONLY):
            self.assertEqual(release_scope.others("2.0.0"), "1.9.0")
            self.assertIsNone(release_scope.others("2.0.1"))

    def test_mistakes_do_not_become_all_systems(self):
        for wrong in ({"window_only": {}}, {}, {**ONLY, "x": 1}, {"windows_only": ["2.0.0"]}, {"windows_only": {"v2.0.0": "1.9.0"}},
                      {"windows_only": {"2.0.0": True}}, {"windows_only": {"2.0.0": "2.0.0"}}, {"windows_only": {"2.0.0": "2.0.1"}},
                      {"windows_only": {"1.9.0": "1.8.0", "2.0.0": "1.9.0"}}, "[]", "{"):
            with self.subTest(wrong), scope(wrong), self.assertRaises(ValueError):
                release_scope.others("3.0.0")

    def test_real_list(self):
        only = release_scope.windows_only()
        for version in only:
            for suffix in (".md", ".en.md"):
                self.assertTrue((ROOT / "public/whatsnew" / (version + suffix)).is_file(), version + suffix)
        # README の案内と一覧の片方だけを直すと、3 OS 分を作るか、案内が違うまま出る。
        version = json.loads((ROOT / "package.json").read_bytes())["version"]
        told = re.findall(r"Mac と Linux は \[([0-9.]+)\]\(\S+/tag/v\1\).*?([0-9.]+) は Windows だけに出しています",
                          (ROOT / "README.md").read_text(encoding="utf8"))
        self.assertEqual(told, [(only[version], version)] if version in only else [])


class Files(unittest.TestCase):
    def test_exact_set(self):
        for value, names, platforms in ((ONLY, 5, 3), (None, 14, 11)):
            with self.subTest(names), scope(value):
                targets, all_names = files.layout("2.0.0")
                self.assertEqual((len(all_names), len(targets)), (names, platforms))
                self.assertEqual(len(files.entries(meta(all_names), "2.0.0", False)), names)
                for wrong in (all_names - {"latest.json"}, all_names - {"UNICREW_2.0.0_x64-setup.exe.sig"},
                              all_names ^ {MAC}, all_names | {"other.zip"}):
                    with self.assertRaisesRegex(ValueError, f"{names}点"):
                        files.entries(meta(wrong), "2.0.0", False)
        with scope(ONLY):
            self.assertEqual(files.layout("2.0.0")[1], WINDOWS)

    def test_feed(self):
        def check(value, version="2.0.0"):
            files.check_feed(value, version, REPO, lambda file: "署名" + file)

        with scope(None):
            everyone = feed()
            check(everyone)
        with scope(ONLY):
            check(feed())
            row = feed()["platforms"]["windows-x86_64"]
            for wrong in (everyone, feed(**{"darwin-aarch64": row}), feed(**{"windows-x86_64": {**row, "signature": "別"}}),
                          feed(**{"windows-x86_64": {**row, "url": row["url"].replace("latest/download", "download/v1.9.0")}})):
                with self.assertRaises(ValueError):
                    check(wrong)
        with scope(None), self.assertRaises(ValueError):
            check({**everyone, "platforms": {k: v for k, v in everyone["platforms"].items() if k.startswith("windows")}})

    def test_way_for_other_systems(self):
        with scope(ONLY):
            name, body = release_draft.text("2.0.0")
            _, names = files.layout("1.9.0")
            old = dict(meta(names), tag_name="v1.9.0", draft=False)
            files.check_others(old, "1.9.0", body)
            self.assertIn("Windows", name)
            self.assertNotRegex(body, r"[{}]|\.dmg|\.AppImage|\.deb|\.rpm")
            # 下書きを使い回すと、説明は前のまま残る。行き先が後ろにある物も通さない
            _, after = body.split("\n## ", 1)
            for release, text in ((old, after), (old, None), (old, "案内\n## 版\n" + body), (old, body.replace("v1.9.0", "v1.8.0")),
                                  ({**old, "draft": True}, body), ({**old, "tag_name": "v1.8.0"}, body),
                                  ({**old, "assets": [a for a in old["assets"] if not a["name"].endswith(".dmg")]}, body)):
                with self.assertRaises(ValueError):
                    files.check_others(release, "1.9.0", text)

    def test_text_for_all_systems(self):
        with scope(None):
            name, body = release_draft.text("2.0.0")
        self.assertEqual(name, "UNICREW v2.0.0")
        self.assertTrue(all(kind in body for kind in (".exe", ".dmg", ".AppImage", ".deb", ".rpm")))


if __name__ == "__main__":
    unittest.main()
