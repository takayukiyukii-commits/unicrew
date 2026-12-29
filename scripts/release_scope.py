"""この版をどの OS に配るか。ふつうは 3 OS。Windows だけの版は .github/release-scope.json に書く。

下書きの作成・ビルドの組み合わせ・出荷の検査・WinGet の準備が、同じ1か所を読む。
タグの push でも手動の実行でも同じ答えになり、1つの下書きに Windows 分とほかの OS 分が混ざらない。
"""
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / ".github/release-scope.json"


def number(version):
    if not (isinstance(version, str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)):
        raise ValueError(f"配る OS の一覧の版を確認できません {version!r}")
    return tuple(map(int, version.split(".")))


def windows_only():
    """Windows だけの版 → Mac と Linux の人が使い続ける版。書き間違いで黙って 3 OS にならないよう、形も確かめる。"""
    if not FILE.is_file():  # 0.13.1 までのタグには無い＝どの版も 3 OS
        return {}
    data = json.loads(FILE.read_bytes())
    if list(data) != ["windows_only"] or not isinstance(data["windows_only"], dict):
        raise ValueError("配る OS の一覧の形が違います")
    for version, keep in data["windows_only"].items():
        if number(keep) >= number(version):
            raise ValueError(f"Mac と Linux の版は、{version} より前の版にしてください")
        if keep in data["windows_only"]:
            raise ValueError(f"{keep} も Windows だけの版です。3 OS がそろった版を書いてください")
    return data["windows_only"]


def others(version):
    """Windows だけの版なら、Mac と Linux の人が使い続ける版（例 0.12.4）。3 OS の版なら None。"""
    return windows_only().get(version)
