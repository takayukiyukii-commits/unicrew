# -*- coding: utf-8 -*-
"""観点13（属人性・配布境界）の機械検査。

公開リポジトリ `takayukiyukii-commits/unicrew` に、社内の絶対パス・個人名・連絡先・
社内限定の符丁・鍵らしきものが混ざっていないかを数える。過去に同型の事故がある
（2026-08 に「公開リポジトリから社内の絶対パスを外す」「HONJIN.md / GEMINI.md を含めない」）。

見るのは **git が追跡しているファイルだけ**（＝実際に配られるもの）。まだ追跡していない
新しいファイルも先に見たいときは `--untracked` を付ける。

# 許諾文の中の連絡先

他社の部品の許諾文（`THIRD_PARTY_LICENSES/` と `vendor/<部品>/LICENSE…`）には、著作権者が自分で
書いた連絡先が載る。許諾文は1文字も変えずに載せる決まりなので、**著作権の表示の中のメールだけ**を
通す。社内の場所・鍵などほかの規則は、許諾文の中でも同じように当てる。

# 他社のロゴ画像

他社のロゴ（Claude・Codex・Gemini など）は配れないので、この公開リポジトリに画像を入れない。
①画像の名前に他社の製品名が入っている ②`local-review/`（手元で見比べるための置き場）が追跡されている
③中身が、過去に入っていたロゴと同じ（名前を変えても分かる）— のどれかで ERROR にする。
毒味: --selftest でわざと汚したファイルを食わせ、落ちるべきときに落ちるか確かめる。
"""
from __future__ import annotations

import argparse
import hashlib
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

# (名前, 正規表現, 説明) — 日本語の窓に限らず、配布物に出てはいけないものだけ
RULES = [
    ("社内の絶対パス(D:)", re.compile(r"[Dd]:[\\/]+(?:company|Downloads|Programs|demoshot)"), "社内PCの置き場が露出する"),
    ("社内の絶対パス(C:Users)", re.compile(r"[Cc]:[\\/]+Users[\\/]+(?!foo|bar|baz|user|users|x|y|z|test|alice|bob|name|username|<|%|\$|\.)[A-Za-z0-9_.-]+"), "利用者名が露出する"),
    ("Windows ユーザー名", re.compile(r"\btakay\b"), "個人の Windows ユーザー名"),
    ("個人メール", re.compile(r"[A-Za-z0-9._%+-]+@(?:gmail|yahoo|outlook|icloud)\.[A-Za-z]{2,}"), "個人の連絡先"),
    ("社内フォルダ名", re.compile(r"company[\\/]+(?:CDO|CMO|CSO|CPO|CFO)|(?:CDO|CMO|CSO|CPO|CFO)（(?:技術|マーケティング|営業|プロダクト|財務)責任者）[\\/]"), "社内の組織フォルダ"),
    ("社内の符丁", re.compile(r"(?:HONJIN\.md|HONJIN:vault-rule|一次情報倉庫|原液|結城さん)"), "社内限定の呼び方・個人名"),
    ("社内サーバの内部パス", re.compile(r"mcp\.uni-core\.jp/mcp|ZBL-[A-Za-z0-9]{6,}"), "会員向けの鍵・内部経路"),
    ("秘密らしき値", re.compile(r"(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})"), "APIキー・トークン"),
]

# 誤検出を避ける除外（正当な用途）
ALLOW = [
    # .gitignore の除外規則そのもの（配らないための行）は正当
    re.compile(r"^\s*!?HONJIN\.md\s*$"),
    # 公開ドメインとしての uni-core.jp（LP・ヘルプへのリンク）は正当
    re.compile(r"https://(?:hub|desk|post|step|reach|unilinks|echo)\.uni-core\.jp"),
]

SKIP_EXT = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".icns", ".webp", ".woff", ".woff2", ".ttf",
            ".mp4", ".mp3", ".zip", ".exe", ".dll", ".pdb", ".lock"}


# 許諾文の置き場。ここでは著作権の表示の中のメールだけを通す（ほかの規則は当てる）
LICENSE_FILE = re.compile(r"^(?:THIRD_PARTY_LICENSES/|vendor/[^/]+/LICENSE[^/]*$)")
COPYRIGHT = re.compile(r"(?i)copyright|\(c\)|©")
MAIL_RULE = "個人メール"

IMAGE_EXT = {".png", ".svg", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".icns", ".avif", ".bmp"}

# 画像の名前に入っていたら止める、他社の会社名・製品名（記号で区切った1語として見る）
LOGO_WORDS = {
    "claude", "anthropic", "openai", "chatgpt", "gpt", "codex", "gemini", "google", "antigravity",
    "cursor", "anysphere", "goose", "grok", "xai", "kimi", "moonshot", "kiro", "opencode", "qwen",
    "alibaba", "ollama", "muse", "meta", "github", "t3", "t3code", "t3tools",
}

# 過去に一度入っていた他社ロゴの中身（sha256）。名前を変えて入れ直しても分かるようにする
LOGO_SHA256 = {
    "e8dba9ae740e482533638ba1f4a45f6dc79cf0695428977f085d210781ae094b": "Claude",
    "2b792fd02073f49e90787a6da3aa18771371eab148c080988bcfb34f949c23ac": "Codex",
    "d2b511e4d9a97bb849526646cf1e7705ffa028a52eb53d847c6c3de1e9a40a73": "Gemini",
    "902bebf8d1dddfaa1175e2c6a09dfe2c37c5c92f7b86b93ead83a789e43f09ff": "Goose",
    "0f8453ea2f603a1e4f1a62b640f3b54ba4a6bdc5c8ed0904cebaacc704f0d134": "OpenCode",
    "774cbc1c7ecec8c935a6091595583d7a92fc8289d6f1db3f071c0f50c61c369f": "Kiro",
    "ad7aaf529ec001319a5fdd5481a147d1293355a8c6619e65036eb459c8291521": "Qwen",
    "6c14f9c3062e953b3ed57ae3e19db931c1c1bba38d4d8d55550544f31d55e469": "Kimi",
    "768cbbf7a7528d6e7b3af8112d7cde43eb6c9c8989ad9b06be8047dae1227463": "Grok",
    "3a76e431d6b2ea68fafbf613c1b0d04264cb0ef1034d7197f82421d8ad388b86": "Cursor",
}


def tracked_files(root: Path, untracked: bool = False) -> list[str]:
    # -z＝日本語の名前を \\343… に変えさせない。統合の途中は同じ名前が3回出るので重なりを外す
    cmd = ["git", "-C", str(root), "ls-files", "-z"]
    if untracked:
        cmd += ["--cached", "--others", "--exclude-standard"]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0:
        raise SystemExit(f"判定不能: git ls-files が失敗しました（{root}）")
    names = [x for x in r.stdout.decode("utf-8", "replace").split("\0") if x.strip()]
    return list(dict.fromkeys(names))


def scan_logos(root: Path, files: list[str], known: dict[str, str] | None = None) -> list[tuple[str, int, str, str]]:
    """他社のロゴ画像が配布物に入っていないか。作業木から消えていても、索引に残っていれば配られるので数える。"""
    known = LOGO_SHA256 if known is None else known
    hits: list[tuple[str, int, str, str]] = []
    for rel in files:
        p = root / rel
        left = "" if p.exists() else "（作業木には無いが索引に残っている。git rm --cached で外す）"
        if rel.startswith("local-review/"):
            hits.append((rel, 0, "手元の見比べ用の置き場", "local-review/ は公開リポジトリに入れない" + left))
            continue
        if p.suffix.lower() not in IMAGE_EXT:
            continue
        # foo.png.png や claudeIcon.svg も見る（大文字の手前でも区切る）
        stem = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "-", p.name)
        words = set(re.split(r"[^a-z0-9]+", stem.lower()))
        named = sorted(words & LOGO_WORDS)
        if named:
            hits.append((rel, 0, "他社のロゴ画像", f"名前に {'・'.join(named)} が入った画像" + left))
            continue
        if p.exists():
            digest = hashlib.sha256(p.read_bytes()).hexdigest()
            if digest in known:
                hits.append((rel, 0, "他社のロゴ画像", f"中身が {known[digest]} のロゴと同じ"))
    return hits


# この検査そのもの。規則と毒味データが「探している形」を必ず含むので、自分は走査しない。
# 🚨 2026-09-04 実測：コミットして追跡対象になった瞬間に自分を12件撃ち、CI が必ず落ちる形になっていた
#    （working tree では未追跡だったので ERROR 0 に見えていた）。**検査は本番の形で1回回す。**
#    ここに秘密を隠せてしまう穴と引き換えなので、このファイルには実在の値を書かない
#    （毒味の値は `foo` `someone@` `sk-abcdef…` のように、見て偽物と分かるものだけにする）。
SELF = Path(__file__).resolve()


def scan(root: Path, files: list[str]) -> list[tuple[str, int, str, str]]:
    hits: list[tuple[str, int, str, str]] = []
    for rel in files:
        p = root / rel
        if p.suffix.lower() in SKIP_EXT or not p.exists():
            continue
        try:
            if p.resolve() == SELF:
                continue
        except OSError:
            pass
        try:
            text = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        license_text = bool(LICENSE_FILE.match(rel))
        for i, line in enumerate(text.splitlines(), 1):
            # ALLOW は「行ごと飛ばす」のではなく「許可した部分だけを伏せる」。
            # 行ごと飛ばすと、許可URLと社内の絶対パスが同じ行に並んだときに本物を見逃す
            # （2026-09-04 ダブル監査・2周目で指摘された）。
            masked = line
            for a in ALLOW:
                masked = a.sub(lambda m: "�" * len(m.group(0)), masked)
            for name, rx, _why in RULES:
                if name == MAIL_RULE and license_text and COPYRIGHT.search(line):
                    continue
                if rx.search(masked):
                    hits.append((rel, i, name, line.strip()[:140]))
    return hits


def _safe(x: str) -> str:
    return x.encode(sys.stdout.encoding or "utf-8", "replace").decode(sys.stdout.encoding or "utf-8", "replace")


def report(root: Path, untracked: bool = False) -> int:
    files = tracked_files(root, untracked)
    if not files:
        print("判定不能: 検査するファイルが0件でした")
        return 1
    hits = scan(root, files) + scan_logos(root, files)
    images = sum(1 for f in files if Path(f).suffix.lower() in IMAGE_EXT)
    print(f"{'追跡と未追跡' if untracked else '追跡'}ファイル {len(files)} 件を検査（うち画像 {images} 件）")
    for rel, i, name, line in hits:
        print(_safe(f"ERROR: {rel}:{i} [{name}] {line}"))
    print(f"ERROR {len(hits)}")
    return 1 if hits else 0


def selftest() -> int:
    cases = [
        ("きれい", "const x = 1;\n// 公開して問題ない行\n", 0),
        ("社内の絶対パス", 'const p = "D:\\\\company\\\\CDO";\n', 1),
        ("Cドライブのユーザー名", 'const p = "C:/Users/takay/AppData";\n', 1),
        ("社内フォルダ名", "// 出典: company/CDO（技術責任者）/成果物/x.js\n", 1),
        ("社内の符丁", "// このフォルダの HONJIN.md を読む\n", 1),
        ("個人メール", "// contact: someone@gmail.com\n", 1),
        ("APIキーらしき値", 'const k = "sk-abcdefghijklmnopqrstuvwxyz012345";\n', 1),
        ("公開ドメインは通す", "// https://hub.uni-core.jp/app へ\n", 0),
        ("許可URLと社内パスが同じ行なら落ちる", "// https://hub.uni-core.jp/app / local: D:/company/CDO\n", 1),
        ("製品名 HONJIN は通す", "| **HONJIN** | 商いの今日 | Releases |\n", 0),
        ("テストの架空パスは通す", 'expect(p("C:/Users/foo/x.md")).toBe(0);\n', 0),
        ("キャラのテンプレ名は通す", "| tmpl-cdo | CDO | 技術責任者 | claude |\n", 0),
    ]
    failed = 0
    for name, body, expect in cases:
        d = Path(tempfile.mkdtemp(prefix="uc_dist_"))
        try:
            subprocess.run(["git", "-C", str(d), "init", "-q"], capture_output=True)
            (d / "a.ts").write_text(body, encoding="utf-8")
            subprocess.run(["git", "-C", str(d), "add", "-A"], capture_output=True)
            n = len(scan(d, ["a.ts"]))
            ok = (n == 0) if expect == 0 else (n >= 1)
            print(f"{'OK ' if ok else 'NG '} {name}: ERROR {n}")
            if not ok:
                failed += 1
        finally:
            shutil.rmtree(d, ignore_errors=True)

    # 置き場と名前で扱いが変わるもの（許諾文の連絡先・他社のロゴ）
    logo = b"\x89PNG fake logo"
    known = {hashlib.sha256(logo).hexdigest(): "毒味"}
    plain = b"\x89PNG our own picture"
    mail = b"Copyright (c) 2020 Someone <someone@gmail.com>\n"
    path_cases: list[tuple[str, str, bytes, int]] = [
        ("許諾文の著作権表示のメールは通す", "THIRD_PARTY_LICENSES/foo/LICENSE", mail, 0),
        ("vendor の許諾文も通す", "vendor/foo/LICENSE", mail, 0),
        ("許諾文でも著作権表示でないメールは落ちる", "THIRD_PARTY_LICENSES/foo/NOTICE.md", b"ask someone@gmail.com\n", 1),
        ("許諾文の中でも社内の絶対パスは落ちる", "THIRD_PARTY_LICENSES/foo/LICENSE", b"Copyright (c) D:/company/x\n", 1),
        ("許諾文でない所の著作権表示のメールは落ちる", "vendor/foo/index.js", b"// " + mail, 1),
        ("ロゴの名前の画像は落ちる", "public/agents/claude.png", plain, 1),
        ("ロゴの名前（大文字区切り）も落ちる", "public/agents/GeminiIcon.svg", b"<svg/>", 1),
        ("名前を変えたロゴも落ちる", "public/agents/agent-01.png", logo, 1),
        ("local-review は画像でなくても落ちる", "local-review/sources.json", b"{}", 1),
        ("自社のロゴは通す", "public/brand/app-icon.png", plain, 0),
        ("製品名の入った画像以外のファイルは通す", "lib/claude.ts", b"export {};\n", 0),
    ]
    for name, rel, body, expect in path_cases:
        d = Path(tempfile.mkdtemp(prefix="uc_dist_"))
        try:
            subprocess.run(["git", "-C", str(d), "init", "-q"], capture_output=True)
            (d / rel).parent.mkdir(parents=True, exist_ok=True)
            (d / rel).write_bytes(body)
            subprocess.run(["git", "-C", str(d), "add", "-A"], capture_output=True)
            files = tracked_files(d)
            n = len(scan(d, files) + scan_logos(d, files, known))
            ok = files == [rel] and ((n == 0) if expect == 0 else (n >= 1))
            print(f"{'OK ' if ok else 'NG '} {name}: ERROR {n}")
            if not ok:
                failed += 1
        finally:
            shutil.rmtree(d, ignore_errors=True)

    # 作業木から消しただけで索引に残っているロゴも数える（コミットすれば配られる）
    n = len(scan_logos(Path(tempfile.gettempdir()) / "uc_no_such_dir", ["local-review/a.png", "public/codex.png"], known))
    ok = n == 2
    print(f"{'OK ' if ok else 'NG '} 索引にだけ残ったロゴも落ちる: ERROR {n}")
    failed += 0 if ok else 1
    total = len(cases) + len(path_cases) + 1
    print(f"selftest: {total - failed}/{total} OK")
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--root", default=str(REPO))
    ap.add_argument("--untracked", action="store_true", help="まだ git に足していない新しいファイルも見る")
    a = ap.parse_args()
    return selftest() if a.selftest else report(Path(a.root), a.untracked)


if __name__ == "__main__":
    sys.exit(main())
