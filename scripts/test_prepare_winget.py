"""公表前の申請準備の検査。外部アクセスやインストールは行わない。"""
from contextlib import nullcontext
from hashlib import sha256
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import prepare_winget as winget


class WinGetTest(unittest.TestCase):
    def setUp(self):
        self.version = "1.2.3"
        self.date = "2026-12-26"
        self.info = dict(Manufacturer="会社", ProductCode="新", UpgradeCode="共通")
        self.files = {"UNICREW_1.2.3_x64-setup.exe": b"setup", "UNICREW_1.2.3_x64_ja-JP.msi": b"msi"}
        setup = dict(InstallerType="nullsoft", Scope="user", Architecture="x64", InstallerLocale="en-US",
                     ProductCode="UNICREW", AppsAndFeaturesEntries=[dict(Publisher="会社")])
        msi = dict(InstallerType="wix", Scope="machine", Architecture="x64", InstallerLocale="ja-JP",
                   ProductCode="旧", AppsAndFeaturesEntries=[dict(Publisher="会社", UpgradeCode="共通")])
        self.docs = [{}, dict(Installers=[setup, msi]), dict(ReleaseNotes="前の説明", ReleaseNotesUrl="前の版"),
                     dict(Publisher="会社")]

    def prepare(self):
        winget.prepare(self.docs, self.version, self.date, self.files, self.info)

    def test_both_installers(self):
        self.prepare()
        self.assertTrue(all(d["PackageVersion"] == self.version for d in self.docs))
        self.assertNotIn("ReleaseNotes", self.docs[2])
        self.assertEqual(self.docs[2]["ReleaseNotesUrl"], f"{winget.RELEASE}/tag/v{self.version}")
        self.assertEqual(self.docs[1]["ReleaseDate"], self.date)
        setup, msi = self.docs[1]["Installers"]
        self.assertEqual(setup["ProductCode"], "UNICREW")
        self.assertEqual(msi["ProductCode"], "新")
        self.assertEqual(msi["AppsAndFeaturesEntries"][0]["ProductCode"], "新")
        for block, (name, data) in zip((setup, msi), self.files.items(), strict=True):
            self.assertEqual(block["InstallerUrl"], f"{winget.RELEASE}/download/v{self.version}/{name}")
            self.assertEqual(block["InstallerSha256"], sha256(data).hexdigest().upper())

    def test_wrong_version_or_publisher(self):
        for field, value in (("ProductCode", "旧"), ("UpgradeCode", "別"), ("Manufacturer", "別")):
            with self.subTest(field), patch.dict(self.info, {field: value}), self.assertRaises(ValueError):
                self.prepare()

    def test_old_structure_without_msi(self):
        self.docs[1]["Installers"].pop()
        with self.assertRaises(ValueError):
            self.prepare()

    @patch("prepare_winget.urllib.request.build_opener")
    def test_site_checks_all_three_redirects(self, opener):
        def redirect(suffix, version="1.2.3"):
            location = f"{winget.RELEASE}/download/v{version}/UNICREW_{version}_{suffix}"
            return nullcontext(SimpleNamespace(status=302, headers={"Location": location}))

        load = opener.return_value.open
        for final in (self.version, "1.2.2"):
            load.side_effect = [redirect("x64-setup.exe"), redirect("universal.dmg"), redirect("amd64.AppImage", final)]
            with self.subTest(final), (nullcontext() if final == self.version else self.assertRaises(ValueError)):
                winget.check_download(self.version)
        # Windows だけの版では、Mac と Linux は前の版のまま。3 OS とも新しい版を指していたら、行き先にファイルが無い
        for rest in ("1.2.2", self.version):
            load.side_effect = [redirect("x64-setup.exe"), redirect("universal.dmg", rest), redirect("amd64.AppImage", rest)]
            with self.subTest("Windows だけ", rest=rest), patch("prepare_winget.others", return_value="1.2.2"), \
                    (nullcontext() if rest == "1.2.2" else self.assertRaises(ValueError)):
                winget.check_download(self.version)


if __name__ == "__main__":
    unittest.main()
