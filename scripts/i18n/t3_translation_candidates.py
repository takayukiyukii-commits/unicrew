"""T3 の翻訳を手元の Git から照合する。公開用の辞書には書き込まない。
python scripts/i18n/t3_translation_candidates.py --t3 <T3のリポジトリ> [--out <新しい作業用フォルダ>]
"""
import argparse
import io
import json
import re
import subprocess
import unicodedata
import tarfile
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REV = "64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff"
APPS = ("web", "desktop", "mobile")
LANGS = ("de", "es", "fr", "ko", "pl", "pt-BR", "ru", "sv", "zh")
SOURCES = {a: f"apps/{a}/src/i18n/translations" for a in APPS}
TOKEN = re.compile(r"\{[A-Za-z_][A-Za-z_0-9]*\}")
UNSAFE = re.compile(r"[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff<>]|https?://|[$%]\{|\{\{|%\w|`")
BRAND = re.compile(r"(?<![a-z0-9])(?:t3(?:[ -]*code)?|t3tools|unicrew|unihub|claude|codex|openai|anthropic|github|gemini|mcp|google|chatgpt|gpt|windows|macos|linux|slack|gitlab|vscode|cursor|copilot)(?![a-z0-9])", re.I)
SENSITIVE = re.compile(r"\b(?:allow|deny|approve\w*|permission\w*|access|trust|delete|remove|reset|install|uninstall|execute|run|force|pay|price|password|secret|upload|publish|sign in|sign out)\b|許可|承認|拒否|削除|支払|課金|パスワード|認証|信頼|全自動", re.I)


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"重複したキー: {key}")
        result[key] = value
    return result


def parse(data):
    obj = json.loads(data, object_pairs_hook=unique)
    if not isinstance(obj, dict):
        raise ValueError("辞書ではありません")
    return obj


def sources(repo):
    # 作業ツリーやネットワークには触れず、指定のコミットから対象の33ファイルと許諾文だけを読む。
    paths = [f"{folder}/{lang}.json" for folder in SOURCES.values() for lang in ("en", "ja", *LANGS)]
    raw = subprocess.check_output(["git", "--no-lazy-fetch", "-C", str(repo), "archive", "--format=tar", REV, "LICENSE", *paths])
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        def read(path):
            member = archive.getmember(path)
            if not member.isfile():
                raise ValueError(path)
            return archive.extractfile(member).read()
        license_text = read("LICENSE").decode()
        if "MIT License" not in license_text or "Copyright (c) 2026 T3 Tools Inc." not in license_text:
            raise ValueError("T3 の許諾文を確認できません")
        return {app: {lang: parse(read(f"{folder}/{lang}.json")) for lang in ("en", "ja", *LANGS)}
                for app, folder in SOURCES.items()}, license_text


def flatten(value):
    # GT の単純な変数だけを {name} に直す。複数形・タグ・式・番号だけの変数は判断しない。
    if isinstance(value, str):
        return value
    if not isinstance(value, list) or not value:
        return None
    parts = []
    for item in value:
        if isinstance(item, str):
            parts.append(item)
        elif (isinstance(item, list) and len(item) == 1 and isinstance(item[0], str)
              and re.fullmatch("[a-zA-Z_][a-zA-Z_0-9]*", item[0])):
            parts.append("{" + item[0] + "}")
        else:
            return None
    return "".join(parts)


def slots(text):
    stripped = TOKEN.sub("", text)
    if "{" in stripped or "}" in stripped or UNSAFE.search(text):
        return None
    return Counter(TOKEN.findall(text))


def assess(pair, refs, translations, reviewed, ambiguous):
    en, ja = pair["en"], pair["ja"]
    reasons = []
    if not refs:
        return ["no_match"]
    if ambiguous or len({r["ja"] for r in refs}) > 1 or len(set(translations)) > 1:
        reasons.append("ambiguous")
    if any(r["ja"] != ja for r in refs):
        reasons.append("different_ja")
    if reviewed != pair:
        reasons.append("unreviewed_context")
    if any(SENSITIVE.search(s) for s in (en, ja)):
        reasons.append("sensitive")
    if any(BRAND.search(unicodedata.normalize("NFKC", s)) for s in (en, ja, *translations) if s):
        reasons.append("proper_name")
    if any(not s or not s.strip() for s in translations):
        reasons.append("missing_or_complex")
    if any(s and s.strip().casefold() in (en.strip().casefold(), ja.strip().casefold()) for s in translations):
        reasons.append("unchanged")
    if slots(en) is None or any(slots(s) != slots(en) for s in (ja, *translations) if s):
        reasons.append("format")
    return reasons


def extract(local, catalogs, reviewed, langs=LANGS):
    index, meanings = defaultdict(list), defaultdict(set)
    protected = defaultdict(set)
    for app, catalog in catalogs.items():
        for key, value in catalog["en"].items():
            text = flatten(value)
            if text:
                # 許可などの訳が別の項目に混ざった場合も、各言語の同じ語を保留する。
                if SENSITIVE.search(text) or SENSITIVE.search(flatten(catalog["ja"].get(key)) or ""):
                    for lang in langs:
                        translated = flatten(catalog[lang].get(key))
                        if translated:
                            protected[lang].add(translated.strip().casefold())
                index[text].append({"app": app, "id": key, "ja": flatten(catalog["ja"].get(key)),
                                    "literal": isinstance(value, str)})
    for pair in local.values():
        meanings[pair["en"]].add(pair["ja"])
    candidates = {lang: {} for lang in langs}
    rows, exact, simple, aligned = {}, 0, 0, 0
    for key, pair in sorted(local.items()):
        en, ja = pair["en"], pair["ja"]
        refs = index.get(en, [])
        if not refs:
            continue
        literal = any(r["literal"] for r in refs)
        exact += int(literal)
        simple += int(not literal)
        aligned += int(all(r["ja"] == ja for r in refs))
        row = dict(pair, sources=refs, excluded={})
        rows[key] = row
        for lang in langs:
            values = [flatten(catalogs[r["app"]][lang].get(r["id"])) for r in refs]
            reasons = assess(pair, refs, values, reviewed.get(key), len(meanings[en]) > 1)
            if any(s and s.strip().casefold() in protected[lang] for s in values):
                reasons.append("sensitive_target")
            if reasons:
                row["excluded"][lang] = reasons
            else:
                candidates[lang][key] = values[0]
    sets = [set(c) for c in candidates.values()]
    summary = {"total": len(local), "exact": exact, "simple_gt": simple, "aligned_ja": aligned,
               "literal_per_language": {lang: sum(any(ref["literal"] for ref in rows[k]["sources"]) for k in c)
                                        for lang, c in candidates.items()},
               "any": len(set.union(*sets)), "all": len(set.intersection(*sets)),
               "per_language": {lang: len(c) for lang, c in candidates.items()},
               "pairs": sum(map(len, sets))}
    return summary, rows, candidates


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--t3", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.out and any(args.out.resolve().is_relative_to(root.resolve()) for root in (ROOT, args.t3)):
        parser.error("出力先は両リポジトリの外にしてください")
    local = {}
    for ns in ("chat", "common"):
        en, ja = [parse((ROOT / "lib/messages" / lang / f"{ns}.json").read_bytes()) for lang in ("en", "ja")]
        if en.keys() != ja.keys() or not all(isinstance(v, str) and v.strip() for d in (en, ja) for v in d.values()):
            raise ValueError(f"{ns} の日英辞書に不足があります")
        local.update({f"{ns}.{k}": {"en": en[k], "ja": ja[k]} for k in en})
    reviewed = parse(Path(__file__).with_name("t3_translation_contexts.json").read_bytes())
    catalogs, license_text = sources(args.t3)
    summary, rows, candidates = extract(local, catalogs, reviewed)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if args.out:
        args.out.mkdir(parents=True, exist_ok=False)
        (args.out / "LICENSE").write_text(license_text, encoding="utf-8", newline="\n")
        (args.out / "NOTICE.md").write_text(
            "# 翻訳の確認候補（未公開）\n\nT3 Code " + REV + "\n\nCopyright (c) 2026 T3 Tools Inc.（MIT、同梱の LICENSE 参照）\n\n"
            + "\n".join(f"- {v}/*.json" for v in SOURCES.values())
            + "\n\n出典のキーと保留理由は review.json に記録。採用前に各言語で意味と画面を確認してください。\n", encoding="utf-8")
        for name, data in {"summary": summary, "review": rows, **candidates}.items():
            (args.out / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
