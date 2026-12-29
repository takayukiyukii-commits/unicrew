"""公開済みの UNICREW に合わせて WinGet の申請用 4 ファイルを作る。送信はしない。"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.request

import yaml

from release_scope import others
from verify_release_files import ROOT, check_feed, entries, require, unique
from verify_version_sync import check as check_version

ID = "ZUBOLAND.UNICREW"
REPO = "takayukiyukii-commits/unicrew"
RELEASE = f"https://github.com/{REPO}/releases"
CATALOG = "manifests/z/ZUBOLAND/UNICREW"
SUFFIXES = ("", ".installer", ".locale.en-US", ".locale.ja-JP")
FILES = tuple(ID + suffix + ".yaml" for suffix in SUFFIXES)


def read_url(url, size=1_000_000):
    with urllib.request.urlopen(url, timeout=90) as response:
        require(response.url.startswith("https://"), "配布元が HTTPS ではありません")
        data = response.read(size + 1)
    require(len(data) <= size, "配布物が予定より大きくなっています")
    return data


def published(version):
    conf = json.loads((ROOT / "src-tauri/tauri.conf.json").read_bytes())
    require(not check_version(ROOT, "v" + version), "申請する版とアプリの版を照合してください")
    feed = RELEASE + "/latest/download/latest.json"
    require(conf["plugins"]["updater"]["endpoints"] == [feed], "アプリの更新先を確認してください")
    meta = json.loads(read_url(f"https://api.github.com/repos/{REPO}/releases/latest"), object_pairs_hook=unique)
    assets = entries(meta, version, True)

    def fetch(name):
        url = f"{RELEASE}/download/v{version}/{name}"
        _, size, digest = assets[name]
        data = read_url(feed if name == "latest.json" else url, size)
        require(len(data) == size and "sha256:" + hashlib.sha256(data).hexdigest() == digest,
                "公開ファイルが一致しません " + name)
        return name, data

    # 署名自体と発行元は verify_release_files.py の出荷検査で確認する。
    with ThreadPoolExecutor(4) as pool:
        files = dict(pool.map(fetch, (name for name in assets if name.endswith((".msi", ".exe", ".sig", ".json")))))
    check_feed(json.loads(files["latest.json"], object_pairs_hook=unique), version, REPO,
               lambda name: files[name + ".sig"].decode("ascii").strip())
    return files, dt.datetime.fromisoformat(meta["published_at"]).date().isoformat()


class LocationOnly(urllib.request.HTTPRedirectHandler):
    # 3 OS の転送先を確認する。ここでは本体を再ダウンロードしない。Windows だけの版では、Mac と Linux は前の版のまま。
    def http_error_302(self, req, fp, code, msg, headers):
        return fp


def check_download(version):
    site = urllib.request.build_opener(LocationOnly)
    rest = others(version) or version
    for os_name, number, suffix in (("win", version, "x64-setup.exe"), ("mac", rest, "universal.dmg"), ("linux", rest, "amd64.AppImage")):
        expected = f"{RELEASE}/download/v{number}/UNICREW_{number}_{suffix}"
        with site.open("https://zuboland.jp/api/unicrew/dl?os=" + os_name, timeout=30) as response:
            require(response.status == 302 and response.headers["Location"] == expected,
                    f"公式ダウンロードの転送先が一致しません（{os_name}）。固定版と公開状態を確認してください")


def previous(version):
    items = json.loads(read_url("https://api.github.com/repos/microsoft/winget-pkgs/contents/" + CATALOG))
    versions = [row["name"] for row in items if row["type"] == "dir"]

    def number(v):
        return tuple(map(int, v.split(".")))

    prior = max(versions, key=number)
    require(number(prior) < number(version), "WinGet に同じ版または新しい版があります")
    root = f"https://raw.githubusercontent.com/microsoft/winget-pkgs/master/{CATALOG}/{prior}/"
    docs = [yaml.safe_load(read_url(root + name)) for name in FILES]
    require(all(d["PackageIdentifier"] == ID and d["PackageVersion"] == prior for d in docs),
            "WinGet の取得元の版が違います")
    return docs


def properties(temp, files, version):
    for ext in ("x64_ja-JP.msi", "x64-setup.exe"):
        name = f"UNICREW_{version}_{ext}"
        (temp / name).write_bytes(files[name])
    # インストールはしない。MSI の Property テーブルを読み取り専用で開く。
    script = r"""
$ErrorActionPreference = "Stop"
$msi = (Get-Item -Path ./*.msi).FullName
$database = (New-Object -ComObject WindowsInstaller.Installer).OpenDatabase($msi, 0)
$view = $database.OpenView('SELECT * FROM `Property`')
$view.Execute()
$values = @{ Setup = (Get-Item -Path ./*.exe).VersionInfo.ProductVersion }
while ($null -ne ($row = $view.Fetch())) {
    if ($row.StringData(1) -in @('Manufacturer','ProductVersion','ProductLanguage','ProductCode','UpgradeCode')) {
        $values[$row.StringData(1)] = $row.StringData(2)
    }
}
$view.Close()
ConvertTo-Json -InputObject $values -Compress -EscapeHandling EscapeNonAscii
"""
    result = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", script],
                            cwd=temp, check=True, stdout=subprocess.PIPE)
    info = json.loads(result.stdout)
    require(info["ProductVersion"] == info["Setup"] == version and info["ProductLanguage"] == "1041",
            "インストーラーの版か言語が違います")
    return info


def prepare(docs, version, date, files, info):
    installer, japanese = docs[1], docs[3]
    blocks = installer["Installers"]
    require([(i["InstallerType"], i["Scope"], i["Architecture"], i["InstallerLocale"]) for i in blocks]
            == [("nullsoft", "user", "x64", "en-US"), ("wix", "machine", "x64", "ja-JP")],
            "WinGet のインストーラー構成が変わっています")
    msi = blocks[1]
    (entry,) = msi["AppsAndFeaturesEntries"]
    require(info["Manufacturer"] == entry["Publisher"] == japanese["Publisher"]
            == blocks[0]["AppsAndFeaturesEntries"][0]["Publisher"]
            and info["UpgradeCode"] == entry["UpgradeCode"] and info["ProductCode"] != msi["ProductCode"],
            "MSI の発行元またはアップグレード用の番号を確認してください")
    entry["ProductCode"] = msi["ProductCode"] = info["ProductCode"]
    installer["ReleaseDate"] = date
    for doc in docs:
        doc["PackageVersion"] = version
        doc.pop("ReleaseNotes", None)
        if "ReleaseNotesUrl" in doc:
            doc["ReleaseNotesUrl"] = f"{RELEASE}/tag/v{version}"
    for block, suffix in zip(blocks, ("x64-setup.exe", "x64_ja-JP.msi"), strict=True):
        name = f"UNICREW_{version}_{suffix}"
        block["InstallerUrl"] = f"{RELEASE}/download/v{version}/{name}"
        block["InstallerSha256"] = hashlib.sha256(files[name]).hexdigest().upper()


def validate(docs, temp, output):
    folder = temp / "manifest"
    folder.mkdir()
    for name, doc in zip(FILES, docs, strict=True):
        schema = f'https://aka.ms/winget-manifest.{doc["ManifestType"]}.{doc["ManifestVersion"]}.schema.json'
        text = yaml.safe_dump(doc, allow_unicode=True, sort_keys=False, width=160)
        (folder / name).write_text(f"# yaml-language-server: $schema={schema}\n\n" + text, encoding="utf-8")
    subprocess.run(["winget", "validate", "--manifest", folder, "--disable-interactivity"], check=True)
    shutil.copytree(folder, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    require(re.fullmatch(r"\d+\.\d+\.\d+", args.version) and not args.output.exists(),
            "版番号と未使用の出力先を指定してください")
    files, date = published(args.version)
    check_download(args.version)
    docs = previous(args.version)
    with tempfile.TemporaryDirectory() as work:
        temp = Path(work)
        prepare(docs, args.version, date, files, properties(temp, files, args.version))
        validate(docs, temp, args.output)
    print(f"申請前の 4 ファイルを作りました {ID} {args.version}（未送信）")


if __name__ == "__main__":
    main()
