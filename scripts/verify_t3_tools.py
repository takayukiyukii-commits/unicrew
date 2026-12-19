"""T3 のソース、接続中の道具名、UNICREW の登録名の差分をローカルで照合する。"""
import argparse
import json
import re
from pathlib import Path

CONSTANTS = {
    "McpToolExposure.TOOL_SEARCH": "tool_search",
    "SEND_TO_USER_TOOL_NAME": "send_to_user",
    "HTML_RENDER_TOOL_NAME": "html_render",
}


def extract(root):
    found = {}
    for path in sorted((root / "apps/server/src/mcp/toolkits").glob("*/tools.ts")):
        text = path.read_text(encoding="utf-8")
        names = []
        for raw in re.findall(r"\bTool\.make\(\s*([^,]+),", text):
            raw = raw.strip()
            name = json.loads(raw) if raw.startswith('"') else CONSTANTS[raw]
            if not re.fullmatch("[a-z0-9_]+", name) or name in names:
                raise ValueError(raw)
            names.append(name)
        if not names:
            raise ValueError(path)
        found[path.parent.name] = names
    if len(found) < 17:
        raise ValueError("T3 の道具の定義が不足しています")
    return found


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("runtime", type=Path)
    args = parser.parse_args()
    source = extract(args.source)
    runtime = set(json.loads(args.runtime.read_text(encoding="utf-8-sig")))
    catalog = Path(__file__).resolve().parents[1] / "src-tauri/src/local_tools/catalog.rs"
    base = catalog.read_text(encoding="utf-8")
    local = set(re.findall(r'\bTool\s*\{\s*name:\s*"([a-z0-9_]+)"', base))
    # 検索と実行の両方が対応する場合だけ、接頭辞付きの名前でも探せると示す。
    prefixed = all(f'{part}.strip_prefix("t3_")' in base for part in ("word", "target"))
    count = len(source)
    for file in (catalog.parent / "catalog").rglob("*.rs"):
        text = file.read_text(encoding="utf-8")
        local.update(re.findall(r'\bdeferred\(\s*"([a-z0-9_]+)"', text))
    # 取り次ぎ用の tool_call は17領域の外で登録される。
    server = args.source / "apps/server/src/mcp/McpHttpServer.ts"
    if "name: McpToolExposure.TOOL_CALL," not in server.read_text(encoding="utf-8"):
        raise ValueError("取り次ぎ用の道具の定義を確認してください")
    source["McpHttpServer"] = ["tool_call"]
    defined = set().union(*source.values())
    print("# T3 と UNICREW の会話の道具の登録名\n")
    print("登録名の一致だけを示す。権限、処理内容、実際の利用可否は別に検査する。\n")
    print(f"T3 の定義 {count} 領域と取り次ぎを合わせて {len(defined)} 件、接続中の一覧 {len(runtime)} 件、UNICREW のローカル定義 {len(local)} 件。\n")
    mapped = {name: name.removeprefix("t3_") if prefixed else name for name in defined | runtime}
    matching = {name for name in defined if mapped[name] in local}
    print(f"接頭辞を考慮した登録名の対応 {len(matching)} 件、未対応 {len(defined - matching)} 件。実際の操作検査は含まない。\n")
    print("|領域|道具|接続中の T3|UNICREW の登録名|\n|---|---|---|---|")
    for area, items in [*source.items(), ("接続中のみ", sorted(runtime - defined)), ("UNICREW のみ", sorted(local - set(mapped.values())))]:
        for name in items:
            target = mapped.get(name, name)
            print(f"|{area}|{name}|{'あり' if name in runtime else '—'}|{target if target in local else '—'}|")
