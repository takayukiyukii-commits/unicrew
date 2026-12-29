"""Windows 上で配布先から取得し直し、配布物と更新一覧を照合する。配る OS は release_scope.py が決める。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from release_draft import ROOT, api, check_tag, require, target
from release_scope import others


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "更新一覧に重複した項目があります")
        result[key] = value
    return result


def layout(version):
    require(re.fullmatch(r"\d+\.\d+\.\d+", version), "版を確認できません")
    nsis = f"UNICREW_{version}_x64-setup.exe"
    msi = f"UNICREW_{version}_x64_ja-JP.msi"
    platforms = {"windows-x86_64": msi, "windows-x86_64-msi": msi, "windows-x86_64-nsis": nsis}
    unsigned = {"latest.json"}
    if others(version) is None:
        app = "UNICREW_universal.app.tar.gz"
        linux = f"UNICREW_{version}_amd64"
        image = linux + ".AppImage"
        platforms |= {
            "linux-x86_64": image, "linux-x86_64-appimage": image, "linux-x86_64-deb": linux + ".deb",
            "linux-x86_64-rpm": f"UNICREW-{version}-1.x86_64.rpm",
            **{f"darwin-{arch}{suffix}": app for arch in ("x86_64", "aarch64") for suffix in ("", "-app")},
        }
        unsigned.add(f"UNICREW_{version}_universal.dmg")
    signed = set(platforms.values())
    return platforms, signed | {s + ".sig" for s in signed} | unsigned


def check_others(meta, version, body):
    """Windows だけの版のとき、Mac と Linux の人が説明の先頭から受け取りに行け、その版がいまも配られているか。"""
    _, names = layout(version)
    require(f"/releases/tag/v{version})" in (body or "").partition("\n## ")[0], "説明の先頭に Mac と Linux の行き先がありません")
    require(meta["tag_name"] == "v" + version and meta["draft"] is False
            and {n for n in names if n.endswith((".dmg", ".AppImage", ".deb", ".rpm"))} <= {a["name"] for a in meta["assets"]},
            "Mac と Linux の人が使う版が配られていません")


def entries(meta, version, published):
    require(meta["tag_name"] == "v" + version and meta["draft"] is (not published)
            and bool(meta["published_at"]) is published and meta["prerelease"] is False,
            "配布先の版または公開状態が違います")
    _, names = layout(version)
    assets = meta["assets"]
    require(len(assets) == len(names) and {a["name"] for a in assets} == names,
            f"配布物・署名・更新一覧の{len(names)}点がそろっていません")
    for a in assets:
        require(type(a["id"]) is int and a["id"] > 0 and a["state"] == "uploaded"
                and 0 < a["size"] < 2 ** 31 and re.fullmatch("sha256:[a-f0-9]{64}", a["digest"]),
                "配布物の状態または確認用の値が不明です")
    return {a["name"]: (a["id"], a["size"], a["digest"]) for a in assets}


def compare_file(path, size, digest):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size == size,
            "配布物の大きさが違います " + path.name)
    with path.open("rb") as file:
        actual = hashlib.file_digest(file, "sha256").hexdigest()
    require("sha256:" + actual == digest, "配布物の内容が一致しません " + path.name)


def check_feed(feed, version, repo, signature):
    required, _ = layout(version)
    require(feed["version"] == version and set(feed["platforms"]) == set(required),
            "更新一覧の版または対象が違います")
    for platform, file in required.items():
        entry = feed["platforms"][platform]
        require(entry["url"] in (f"https://github.com/{repo}/releases/{part}/{file}"
                                 for part in ("latest/download", "download/v" + version))
                and entry["signature"] and entry["signature"] == signature(file),
                "更新先または更新用署名が違います " + platform)


def verify(directory, version, repo, assets, pubkey):
    platforms, names = layout(version)
    require(set(assets) == names == {p.name for p in directory.iterdir()}, "確認対象のファイルが違います")
    for name, (_, size, digest) in assets.items():
        compare_file(directory / name, size, digest)
    check_feed(json.loads((directory / "latest.json").read_bytes(), object_pairs_hook=unique), version, repo,
               lambda file: (directory / (file + ".sig")).read_text(encoding="ascii").strip())
    signed = sorted(set(platforms.values()))
    # 取得に必要な認証は、配布物の検査に渡さない。
    env = {k: v for k, v in os.environ.items() if k not in ("GH_TOKEN", "GITHUB_TOKEN")}
    subprocess.run(["cargo", "run", "--quiet", "--locked", "--release", "--manifest-path",
                    ROOT / "scripts/release-check/Cargo.toml", "--", pubkey,
                    *(directory / f for f in signed)], check=True, env=env)
    require(sys.platform == "win32", "発行元の確認には Windows が必要です")
    # インストーラー2つと、その中の本体（MSI と NSIS の両方）を確かめる。取り出す先は確認対象の外に置く。
    with tempfile.TemporaryDirectory() as work:
        subprocess.run(["pwsh.exe", "-NoProfile", "-NonInteractive", "-File",
                        ROOT / "scripts/verify-windows-installers.ps1",
                        "-Msi", directory / f"UNICREW_{version}_x64_ja-JP.msi",
                        "-Setup", directory / f"UNICREW_{version}_x64-setup.exe", "-WorkDir", work],
                       check=True, env=env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release_id", type=int)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--published", action="store_true")
    args = parser.parse_args()
    require(args.release_id > 0, "配布先を指定してください")
    repo = os.environ.get("GITHUB_REPOSITORY", "takayukiyukii-commits/unicrew")
    require(re.fullmatch(r"[\w.-]+/[\w.-]+", repo), "リポジトリを確認できません")
    prefix = "repos/" + repo
    version = json.loads((ROOT / "package.json").read_bytes())["version"]
    tag = "v" + version
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    keep = others(version)

    def current():
        if args.published:
            check_tag(api, prefix, tag, commit)
            meta = api(prefix + "/releases/latest")
        else:
            target(api, prefix, tag, commit, "", args.release_id)
            meta = api(prefix + "/releases/" + str(args.release_id))
        require(meta["id"] == args.release_id, "指定した配布先と違います")
        if keep:
            check_others(api(prefix + "/releases/tags/v" + keep), keep, meta["body"])
        return entries(meta, version, args.published)

    assets = current()
    directory = args.directory.resolve()
    directory.mkdir(parents=True, exist_ok=False)
    for name, (asset_id, _, _) in assets.items():
        with (directory / name).open("xb") as output:
            subprocess.run(["gh", "api", "-H", "Accept: application/octet-stream",
                            f"{prefix}/releases/assets/{asset_id}"], stdout=output, check=True, timeout=600)
    config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_bytes())
    verify(directory, version, repo, assets, config["plugins"]["updater"]["pubkey"])
    require(assets == current(), "確認中に配布物が変わりました")
    platforms, names = layout(version)
    print("OK", tag, commit, f"Windows だけの版（Mac と Linux は {keep}）" if keep else "3 OS の版",
          f"{len(names)}点、更新先{len(platforms)}件、更新用署名{len(set(platforms.values()))}件、"
          "Windowsのインストーラー2件と中の本体2件の発行元と時刻")


if __name__ == "__main__":
    main()
