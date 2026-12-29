"""配布先を署名するソースと1対1に固定する。公開済み・別の内容の下書きには送らない。"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import time

from release_scope import others

ROOT = Path(__file__).resolve().parents[1]


def require(good, message):
    if not good:
        raise ValueError(message)


def api(path, body=None):
    command = ["gh", "api", path]
    if body is not None:
        command += ["--method", "POST", "--input", "-"]
    elif path.endswith("/releases?per_page=100"):
        command += ["--paginate", "--slurp"]
    result = subprocess.run(command, input=None if body is None else json.dumps(body).encode(),
                            stdout=subprocess.PIPE, check=True, timeout=120)
    return json.loads(result.stdout)


def check_tag(call, prefix, tag, commit):
    obj = call(prefix + "/git/ref/tags/" + tag)["object"]
    # 注釈付きタグも、最後に指すコミットを突き合わせる。
    if obj["type"] == "tag":
        require(re.fullmatch("[a-f0-9]{40}", obj["sha"]), "タグを確認できません")
        obj = call(prefix + "/git/tags/" + obj["sha"])["object"]
    require(obj["type"] == "commit" and obj["sha"] == commit, "タグとビルド対象が一致しません")


def text(version):
    """下書きの題名と説明。Windows だけの版は、Mac と Linux の人の行き先を説明の先頭に置く。"""
    keep = others(version)
    if keep is None:
        return "UNICREW v" + version, (ROOT / ".github/release-body.md").read_text(encoding="utf8")
    body = (ROOT / ".github/release-body-windows.md").read_text(encoding="utf8")
    return f"UNICREW v{version}（Windows 版）", body.replace("{version}", version).replace("{others}", keep)


def target(call, prefix, tag, commit, body, expected=None, name=None):
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag), "正式な版のタグが必要です")
    require(re.fullmatch("[a-f0-9]{40}", commit), "コミットを確認できません")
    marker = "<!-- unicrew-source=" + commit + " -->"

    def one():
        pages = call(prefix + "/releases?per_page=100")
        require(isinstance(pages, list) and pages and all(isinstance(p, list) for p in pages),
                "配布先の一覧が不明です")
        rows = [r for p in pages for r in p if r["tag_name"] == tag]
        require(len(rows) <= 1, "同じタグの配布先が複数あります")
        if not rows:
            return None
        row = rows[0]
        require(row["draft"] is True and row["prerelease"] is False and not row["published_at"],
                "公開済みまたは先行版の配布先は変更できません")
        body_markers = [line for line in row["body"].splitlines() if "<!-- unicrew-source=" in line]
        require(type(row["id"]) is int and row["id"] > 0 and body_markers == [marker],
                "このコミットの下書きと確認できません")
        return row["id"]

    check_tag(call, prefix, tag, commit)
    current = one()
    if expected is not None:
        require(current == expected, "作成時と配布先が変わりました")
    elif current is None:
        row = call(prefix + "/releases", {
            "tag_name": tag, "name": name or "UNICREW " + tag, "target_commitish": commit,
            "body": body.strip() + "\n\n" + marker, "draft": True, "prerelease": False,
        })
        require(row["draft"] is True and row["tag_name"] == tag, "下書きが作成できませんでした")
        current = row["id"]
        require(type(current) is int and current > 0, "作成した下書きの番号が不明です")
        # 作った直後は一覧にまだ載らないことがある。作成は一度だけにし、見つからない間だけ再照会する。
        listed = one()
        for delay in (1, 2, 4):
            if listed is not None:
                break
            time.sleep(delay)
            listed = one()
        require(current == listed, "下書きを再確認できませんでした")
    check_tag(call, prefix, tag, commit)
    return current


def selftest():
    from unittest.mock import patch

    sha = "a" * 40
    other = "b" * 40
    tag = "v0.10.1"
    entry = dict(id=123, tag_name=tag, published_at=None, draft=True, prerelease=False,
                 body="<!-- unicrew-source=" + sha + " -->")

    def fixture(rows, *, annotated=False, moved=False, changed=False, create=False, wrong=False,
                hidden=0, replaced=False):
        writes = []
        reads = []
        def call(path, body=None):
            nonlocal hidden
            if "/git/ref/tags/" in path:
                reads.append(1)
                obj = {"type": "commit", "sha": other if moved or (changed and len(reads) > 1) else sha}
                return {"object": {"type": "tag", "sha": other} if annotated else obj}
            if "/git/tags/" in path:
                return {"object": {"type": "commit", "sha": sha}}
            if path.endswith("/releases?per_page=100"):
                if writes and hidden:
                    hidden -= 1
                    return [[]]
                return [[], rows]
            require(create and body["draft"] is True and body["target_commitish"] == sha, "意図しない送信")
            require(not writes, "作成を繰り返しました")
            writes.append(body)
            rows.append({**entry, "body": body["body"], "id": 456 if replaced else 123})
            return entry
        result = target(call, "", tag, sha, "案内", 456 if wrong else None)
        require(result == 123 and len(writes) == int(create), "作成数または宛先が違います")

    fixture([], create=True)
    with patch("time.sleep") as wait:
        fixture([], create=True, hidden=2)
        assert [step.args[0] for step in wait.call_args_list] == [1, 2]
    for missing, replaced, delays in [(4, False, [1, 2, 4]), (0, True, [])]:
        with patch("time.sleep") as wait:
            try:
                fixture([], create=True, hidden=missing, replaced=replaced)
            except ValueError as error:
                require(str(error) == "下書きを再確認できませんでした", "拒否の理由が違います")
            else:
                raise AssertionError("作成した下書きと一致しません")
            assert [step.args[0] for step in wait.call_args_list] == delays
    fixture([entry])
    fixture([entry], annotated=True)
    for rows, opts in [
        ([{**entry, "draft": False}], {}), ([{**entry, "published_at": "yesterday"}], {}),
        ([{**entry, "prerelease": True}], {}), ([{**entry, "body": "別の版"}], {}),
        ([{**entry, "body": entry["body"] + "\n" + entry["body"].replace(sha, other)}], {}),
        ([entry, entry], {}), ([entry], {"moved": True}), ([entry], {"changed": True}),
        ([entry], {"wrong": True}), ([], {"wrong": True}),
    ]:
        try:
            fixture(rows, **opts)
        except ValueError as error:
            require(str(error) not in ("意図しない送信", "作成数または宛先が違います"), "配布先の再利用を許可しました")
        else:
            raise AssertionError("配布を止めませんでした")
    print("OK 作成・一覧への反映待ち・再利用・注釈付きタグと、公開済み・重複・対象の変化など12通りの拒否")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--selftest", action="store_true")
    parser.add_argument("--verify", type=int)
    args = parser.parse_args()
    if args.selftest:
        selftest()
        return
    require(os.environ.get("GITHUB_ACTIONS") == "true", "配布処理は Actions 専用です")
    tag = os.environ["TAG"]
    version = json.loads((ROOT / "package.json").read_text(encoding="utf8"))["version"]
    require(tag == "v" + version, "タグと配布版の版数が違います")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    name, body = text(version)
    release = target(api, "repos/" + os.environ["GITHUB_REPOSITORY"], tag, commit, body, args.verify, name)
    keep = others(version)
    if args.verify is None:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf8") as output:
            print(f"release_id={release}\ncommit={commit}\ntag={tag}\nwindows_only={'true' if keep else 'false'}", file=output)
    print("確認した下書き", release, tag, commit, f"Windows だけの版（Mac と Linux は {keep}）" if keep else "3 OS の版")


if __name__ == "__main__":
    main()
