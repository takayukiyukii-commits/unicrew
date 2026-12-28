"""設定の全項目について、検索で名前を打って選ぶと、その行（いまの状態で出ない項目は理由と代わりの行）へフォーカスが移り、少しのあいだ枠で示されるかを、配布用の画面で確かめる。

- 項目の一覧は lib/settings-registry.ts から取る（設定の画面に出さない項目・廃止予定の項目は除く）
- 検索の結果に出ない項目は NG（名前で探せない）
- 選んだあと、フォーカスがその項目（使えない入力ならその行）か、決めた代わりの行にあり、data-settings-flash が付いていること
- いまの状態で出ない項目では、本文の上に理由（role=status）が出ること
通信と実アプリへの操作は行わない。
"""
import json
import re
import sys
from pathlib import Path

from verify_chat_recovery import BRIDGE, URL, route, seed, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
HIDDEN = {"voiceLive": "voiceInput", "codexWsl": None}  # components/SettingsModal.tsx の WHEN_HIDDEN と同じ


def items():
    out = []
    for line in (ROOT / "lib/settings-registry.ts").read_text(encoding="utf-8").splitlines():
        m = re.match(r'\s*\{ id: "([^"]+)", section: "([^"]+)", labelKey: "([^"]+)"', line)
        if m and "notInSettingsScreen: true" not in line and "retiring: true" not in line:
            out.append(m.groups())
    return out


def main():
    langs = sys.argv[1:] or ["ja", "en"]
    return max(check(lang) for lang in langs)


def check(lang):
    messages = json.loads((ROOT / f"lib/messages/{lang}/common.json").read_text(encoding="utf-8"))
    bad = []
    rows = items()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        data, _ = seed(lang, None)
        with browser.new_context(locale=lang, viewport={"width": 1440, "height": 900}, service_workers="block") as ctx:
            ctx.set_default_timeout(9000)
            ctx.route("**/*", route)
            # 配布版では配列を返す。未定義コマンドの既定の null では一覧を描けない。
            ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)).replace(
                "switch (cmd) {", 'switch (cmd) {case "browser_auth_accounts":case "cli_profiles":return [];'))
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(URL)
            page.locator("[data-boss-composer]:visible").first.wait_for()
            page.keyboard.press("Control+,")
            page.locator(".settings-panel").wait_for()
            box = page.locator(".settings-search input")
            for sid, sec, key in rows:
                label = messages.get(key, "")
                box.fill(label)
                option = page.locator(f'[id="settings-search-result-{sid}"]')
                if not label or option.count() == 0:
                    bad.append(f"{sid}: 名前（{label}）で探しても結果に出ない")
                    continue
                option.click()
                fallback = HIDDEN.get(sid, sid) if sid in HIDDEN else sid
                got = page.evaluate("""([sid, fallback]) => {
                  const a = document.activeElement; if (!a || !a.closest('.settings-body')) return 'フォーカスが本文に無い';
                  const want = [sid, fallback].filter(Boolean).map(id => document.querySelector('[data-testid="setting-' + id + '"]')).filter(Boolean);
                  const ok = want.some(w => w === a || a.contains(w) || w.contains(a)) || a.matches('[data-ai-row],summary');
                  if (!ok) return 'フォーカスが別の所: ' + a.outerHTML.slice(0, 80);
                  if (!a.hasAttribute('data-settings-flash')) return '枠で示していない';
                  return '';
                }""", [sid, fallback])
                note = page.locator("[data-settings-note]").inner_text().strip()
                if sid in HIDDEN and page.locator(f'[data-testid="setting-{sid}"]').count() == 0:
                    if not note:
                        bad.append(f"{sid}: 出ない理由を出していない")
                    if HIDDEN[sid] is None:
                        # 代わりの行が無い項目は、節の先頭の見出しへ移る
                        # （前の判定は代わりの行を探すので、ここで置き換える。枠の判定はここでもする）
                        got = page.evaluate("""() => { const a = document.activeElement;
                          const sec = document.querySelector('.settings-body [data-settings-sec]:not([hidden])');
                          const first = sec && (sec.querySelector('h3, h4, legend') ?? sec);
                          if (!first || a !== first) return '節の先頭の見出しへ移っていない: ' + (a ? a.outerHTML.slice(0, 80) : '');
                          return a.hasAttribute('data-settings-flash') ? '' : '枠で示していない'; }""")
                    if not page.evaluate("() => (document.activeElement?.getAttribute('aria-describedby') ?? '').split(/\\s+/).includes('settings-note')"):
                        bad.append(f"{sid}: 移った先が理由に結ばれていない")
                    if HIDDEN[sid]:
                        # 移った先の設定を変えたら（音声の入力先を切り替えた等）、古い理由は消える
                        # 本当に選び直して確かめ、元に戻す
                        moved = page.get_by_test_id(f"setting-{HIDDEN[sid]}")
                        values = moved.evaluate("e => [...e.options].map(o => o.value)")
                        before = moved.input_value()
                        moved.select_option(next(v for v in values if v != before))
                        if page.locator("[data-settings-note]").inner_text().strip():
                            bad.append(f"{sid}: 設定を変えても理由が残った")
                        moved.select_option(before)
                elif note:
                    bad.append(f"{sid}: 出ている項目なのに理由を出した（{note}）")
                if got:
                    bad.append(f"{sid}: {got}")
            if errors:
                bad.append("ページの誤り: " + "; ".join(errors[:3]))
        browser.close()
    for b in bad:
        print("NG", b, flush=True)
    print(f"{'OK' if not bad else 'NG'} settings_targets {lang} {len(rows)} 項目・NG {len(bad)}", flush=True)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
