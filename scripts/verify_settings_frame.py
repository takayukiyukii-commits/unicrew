"""設定の窓の形を、T3 Code v0.1.16 の設定（AppRouteModal・SettingsSidebarNav・設定の見出し）と同じ寸法かを配布用の画面で確かめる。

- 40rem 未満：全画面・角なし。40rem 以上：周りに24px（64rem 以上は40px）、最大 80rem × 60rem、角16px、枠線
- 本文の列の上に48pxの見出し。いまの節の名前と閉じるボタン。節を移ると見出しの名前も替わる
- 48rem 未満は節の列が56pxの絵だけの列。虫眼鏡で検索を開くと列が本文の上に広がり、Esc で検索だけ閉じて虫眼鏡へ戻る
- 48rem 以上は節の列 240px で、名前が見える
- 検索中の Esc は、検索の欄・結果・閉じるボタンのどこにいても検索だけ閉じ、見えている方（虫眼鏡か検索の欄）へ戻る
- 細い列で検索を開いたまま節を選ぶと、重ねた検索をしまって本文を見せる
- 検索していないときの Esc は設定の窓を閉じ、開く前にいた所（入力欄）へフォーカスを戻す
- キー：検索の結果は欄のまま ↑↓（端で回る）・Enter で開く。節の一覧は ↑↓・Home・End でフォーカスだけ移す。Tab は窓の中だけを回る
- 本文：上24px・下48px・左右20px（40rem 以上は24px）、中身は最大56remで中央。節の見出し16px。節の幅が32rem 未満なら切り替えを名前の下へ
通信と実アプリへの操作は行わない。
"""
import json
import sys
from pathlib import Path

from verify_chat_recovery import BRIDGE, URL, route, seed, sync_playwright

SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
CASES = [(1440, 900), (1280, 1100), (900, 760), (700, 700), (390, 760)]


def near(a, b, tol=1.5):
    return abs(a - b) <= tol


def verify(browser, lang, width, height):
    errors = []
    data, _ = seed(lang, None)
    with browser.new_context(locale=lang, viewport={"width": width, "height": height}, service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        composer = page.locator("[data-boss-composer]:visible").first
        composer.wait_for()
        typing = composer.locator("textarea").first if composer.locator("textarea").count() else composer
        typing.focus()
        page.keyboard.press("Control+,")
        panel = page.locator(".settings-panel")
        panel.wait_for()
        box = panel.bounding_box()
        radius = panel.evaluate("e => getComputedStyle(e).borderTopLeftRadius")
        if width < 640:
            assert near(box["width"], width) and near(box["height"], height) and radius == "0px", (box, radius)
        else:
            pad = 40 if width >= 1024 else 24
            assert near(box["width"], min(width - 2 * pad, 1280)), box
            assert near(box["height"], min(height - 2 * pad, 960)), box
            assert radius == "16px", radius
            assert panel.evaluate("e => getComputedStyle(e).borderTopWidth") == "1px"

        head = page.locator(".settings-head")
        assert near(head.bounding_box()["height"], 48), head.bounding_box()
        current = page.locator("[data-settings-current]")
        first = current.inner_text().strip()
        assert first and first != ("設定" if lang == "ja" else "Settings"), first
        assert head.get_by_role("button", name="閉じる" if lang == "ja" else "Close").is_visible()

        nav = page.locator("[data-settings-nav]")
        rail = width < 768
        # 開いた直後のフォーカスは窓の中：広い窓は検索の欄、細い列は虫眼鏡（隠れた欄に置くと Esc が届かない）
        first_focus = "[data-settings-search-open]" if rail else ".settings-search input"
        page.wait_for_function("s => document.activeElement?.matches(s)", arg=first_focus)
        assert near(nav.bounding_box()["width"], 56 if rail else 240), nav.bounding_box()
        label = "見た目と読みやすさ" if lang == "ja" else "Appearance & readability"
        link = page.locator(".settings-page-links").get_by_role("button", name=label, exact=True)
        assert link.is_visible()
        assert link.locator(".settings-nav-label").evaluate("e => e.getBoundingClientRect().width") <= (1 if rail else 999)
        link.click()
        assert current.inner_text().strip() == label, current.inner_text()

        if rail:
            opener = page.locator("[data-settings-search-open]")
            assert opener.is_visible()
            opener.click()
            search = page.locator(".settings-search input")
            page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")
            columns = page.locator(".settings-columns").bounding_box()
            assert near(nav.bounding_box()["width"], columns["width"]), (nav.bounding_box(), columns)
            page.keyboard.press("Escape")
            assert page.locator(".settings-panel").is_visible(), "検索の Esc で設定の窓まで閉じた"
            assert near(nav.bounding_box()["width"], 56), nav.bounding_box()
            assert opener.evaluate("e => e === document.activeElement"), "検索を閉じたあと虫眼鏡へ戻らない"
            # 結果のボタン・検索の閉じるボタンにいても、Esc で検索だけ閉じる
            for where in ("result", "close"):
                opener.click()
                page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")
                search.fill("言語" if lang == "ja" else "language")
                target = nav.locator("ul li button").first if where == "result" else nav.locator("[data-settings-search-close]")
                target.focus()
                page.keyboard.press("Escape")
                assert page.locator(".settings-panel").is_visible(), where
                assert near(nav.bounding_box()["width"], 56), (where, nav.bounding_box())
                assert opener.evaluate("e => e === document.activeElement"), where
            # 検索を開いたまま節を選ぶと、重ねた検索をしまって本文を見せる
            opener.click()
            page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")
            general = "一般" if lang == "ja" else "General"
            nav.locator(".settings-page-links").get_by_role("button", name=general, exact=True).focus()
            page.keyboard.press("Enter")
            assert current.inner_text().strip() == general, current.inner_text()
            assert near(nav.bounding_box()["width"], 56), nav.bounding_box()
        else:
            search = page.locator(".settings-search input")
            assert search.is_visible()
            assert not page.locator("[data-settings-search-open]").is_visible()
            # 広い窓では、Esc で検索の言葉を消して検索の欄に残る
            # 一覧の外（見出しの閉じるボタン）からの Esc でも、検索中ならまず検索だけを閉じる
            for where in ("result", "head"):
                search.fill("言語" if lang == "ja" else "language")
                target = nav.locator("ul li button").first if where == "result" else head.get_by_role("button", name="閉じる" if lang == "ja" else "Close")
                target.focus()
                page.keyboard.press("Escape")
                assert page.locator(".settings-panel").is_visible(), where
                assert search.input_value() == "", where
                page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")
            # 何も打たずに Ctrl+F の検索から見出しの閉じるへ移っても、最初の Esc は検索だけを閉じて欄へ戻る
            head.get_by_role("button", name="閉じる" if lang == "ja" else "Close").focus()
            page.keyboard.press("Control+f")
            page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")
            head.get_by_role("button", name="閉じる" if lang == "ja" else "Close").focus()
            page.keyboard.press("Escape")
            assert page.locator(".settings-panel").is_visible(), "空の検索から見出しへ移った Esc で設定まで閉じた"
            page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")  # 戻すのは次の描画（rAF）

        # 検索の結果：フォーカスは欄のまま ↑↓ で選び（端で反対側へ回る）、Enter で開く（T3 と同じ combobox）
        if rail:
            page.locator("[data-settings-search-open]").click()
            page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")
        box_in = page.locator(".settings-search input")
        options = nav.locator('[role="option"]')
        for word in (["音声", "表示", "AI", "の"] if lang == "ja" else ["voice", "show", "AI", "a"]):
            box_in.fill(word)
            count = options.count()
            if count > 12:
                break
        assert count > 12, ("12件より多い結果も選べることを確かめたい", count)
        assert box_in.get_attribute("role") == "combobox" and box_in.get_attribute("aria-expanded") == "true"
        ids = [options.nth(i).get_attribute("id") for i in range(count)]
        assert box_in.get_attribute("aria-activedescendant") == ids[0]
        page.keyboard.press("ArrowDown")
        assert box_in.get_attribute("aria-activedescendant") == ids[1]
        page.keyboard.press("ArrowUp")
        page.keyboard.press("ArrowUp")
        assert box_in.get_attribute("aria-activedescendant") == ids[-1], "↑ で最後へ回らない"
        assert options.nth(count - 1).get_attribute("aria-selected") == "true"
        assert box_in.evaluate("e => e === document.activeElement")
        want = options.nth(count - 1).locator("div").nth(1).inner_text().split(" · ")[0].strip()
        page.keyboard.press("Enter")
        assert current.inner_text().strip() == want, (current.inner_text(), want)
        assert box_in.input_value() == ""
        # 検索で移った見出し（tabIndex -1）からの Tab は、その次の操作へ進む（検索の欄へ戻らない）
        if rail:
            page.locator("[data-settings-search-open]").click()
            page.wait_for_function("() => document.activeElement?.matches('.settings-search input')")
            box_in.fill("音声" if lang == "ja" else "voice")
            assert page.locator("#settings-search-results [role=option]").count() > 1
            # 重ねた検索の間は、Tab で覆われた本文へ進まない。結果は ↑↓ で選ぶので Tab では止まらない
            for _ in range(4):
                page.keyboard.press("Tab")
                assert page.evaluate("() => !!document.activeElement?.closest('.settings-nav')"), "重ねた検索の裏へ Tab が進んだ"
                assert not page.evaluate("() => !!document.activeElement?.matches('[role=option]')"), "Tab が検索の結果に止まった"
            box_in.focus()
            box_in.fill("言語" if lang == "ja" else "language")
        else:
            box_in.fill("言語" if lang == "ja" else "language")
        page.locator('[id="settings-search-result-language"]').click()
        heading = page.get_by_test_id("setting-language")
        page.wait_for_function("e => e === document.activeElement", arg=heading.element_handle())
        # アプリの「動きを減らす」でも、枠は消えずに止まって残る
        page.evaluate("() => document.documentElement.setAttribute('data-motion', 'reduce')")
        page.wait_for_timeout(100)
        still = heading.evaluate("e => { const s = getComputedStyle(e); return [e.hasAttribute('data-settings-flash'), s.animationName, s.outlineColor]; }")
        page.evaluate("() => document.documentElement.removeAttribute('data-motion')")
        assert still[0] and still[1] == "none" and still[2].replace(" ", "") not in ("rgba(0,0,0,0)", "transparent"), ("動きを減らす設定で枠が残らない", still)
        page.keyboard.press("Tab")
        assert page.evaluate("""() => { const h = document.querySelector('[data-testid="setting-language"]'); const a = document.activeElement;
          return !!a && !!(h.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) && !!a.closest('[data-settings-sec="general"]'); }"""), "見出しからの Tab が次の操作へ進まない"
        heading.focus()
        page.keyboard.press("Shift+Tab")
        assert page.evaluate("""() => { const h = document.querySelector('[data-testid="setting-language"]'); const a = document.activeElement;
          return !!a && !!a.closest('.settings-panel') && !!(h.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_PRECEDING) && !a.matches('.settings-panel footer button'); }"""), "見出しからの Shift+Tab が前の操作へ戻らない"
        # 節の一覧は ↑↓・Home・End でフォーカスだけを移す（いまの節は変わらない）
        before = current.inner_text().strip()
        pages = nav.locator("[data-settings-page]")
        pages.first.focus()
        page.keyboard.press("ArrowDown")
        assert pages.nth(1).evaluate("e => e === document.activeElement")
        page.keyboard.press("End")
        assert pages.last.evaluate("e => e === document.activeElement")
        page.keyboard.press("ArrowDown")
        assert pages.last.evaluate("e => e === document.activeElement"), "最後で ↓ を押すと外へ出た"
        page.keyboard.press("Home")
        assert pages.first.evaluate("e => e === document.activeElement")
        assert current.inner_text().strip() == before, "矢印で節が開いた"
        # Tab は設定の窓の中だけを回る
        for _ in range(4):
            page.keyboard.press("Shift+Tab")
            assert page.evaluate("() => !!document.activeElement?.closest('.settings-panel')"), "Shift+Tab で窓の外へ出た"
        page.locator(".settings-panel footer button, .settings-panel button").last.focus()
        last = page.evaluate("() => document.activeElement?.outerHTML.slice(0, 80)")
        page.keyboard.press("Tab")
        assert page.evaluate("() => !!document.activeElement?.closest('.settings-panel')"), ("Tab で窓の外へ出た", last)
        # 節の列と本文は別々に送る
        assert page.locator(".settings-body").evaluate("e => getComputedStyle(e).overflowY") == "auto"
        assert page.locator("[data-settings-nav] > div:last-child").evaluate("e => getComputedStyle(e).overflowY") == "auto"
        # 本文の入れ物：上24px・下48px・左右20px（40rem 以上は24px）、中身は最大56remで中央。節の見出しは16px
        body = page.locator(".settings-body")
        pad = body.evaluate("e => { const s = getComputedStyle(e); return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft]; }")
        side = "24px" if width >= 640 else "20px"
        assert pad == ["24px", side, "48px", side], pad
        nav.locator('[data-settings-page="general"]').click()
        sec = page.locator('[data-settings-sec="general"]')
        inner = body.evaluate("e => e.clientWidth") - 2 * int(side[:-2])
        sbox, bbox = sec.bounding_box(), body.bounding_box()
        assert near(sbox["width"], min(inner, 896)), (sbox, inner)
        left = sbox["x"] - bbox["x"]
        right = bbox["x"] + body.evaluate("e => e.clientWidth") - (sbox["x"] + sbox["width"])
        assert near(left, right), (left, right)
        heading = page.get_by_test_id("setting-language")
        assert heading.evaluate("e => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight]") == ["16px", "600"]
        assert sec.evaluate("e => getComputedStyle(e).rowGap") == "20px"
        between = sec.locator(":scope > section + section").first
        assert between.evaluate("e => getComputedStyle(e).marginTop") == "12px"
        # 切り替えの行は、節の幅が32rem 未満なら名前の下に切り替えを置く
        nav.locator('[data-settings-page="appearance"]').click()
        row = page.locator('[data-settings-sec="appearance"] label:has(> input[type="checkbox"])').first
        wide = page.locator('[data-settings-sec="appearance"]').bounding_box()["width"] >= 512
        assert row.evaluate("e => getComputedStyle(e).flexDirection") == ("row" if wide else "column"), (width, wide)
        rbox, cbox = row.bounding_box(), row.locator("> input").bounding_box()
        if wide:
            assert cbox["x"] + cbox["width"] > rbox["x"] + rbox["width"] - 4, (rbox, cbox)
        else:
            assert near(cbox["x"], rbox["x"], 2) and cbox["y"] > rbox["y"] + 8, (rbox, cbox)
            # 名前と説明も行の始まりにそろえる（真ん中に寄らない）
            for r in page.locator('[data-settings-sec="appearance"] label:has(> input[type="checkbox"])').all()[:4]:
                text = r.locator("> :not(input)").first.bounding_box()
                assert near(text["x"], r.bounding_box()["x"], 2), (r.bounding_box(), text)
                toggle = r.locator("> input").bounding_box()
                assert toggle["y"] >= text["y"] + text["height"] - 1, ("切り替えが名前の上にある", text, toggle)
        # 節を選んでも窓そのものは動かない（見出しが上に隠れない）。節の列は自分の中で送る
        assert panel.evaluate("e => e.scrollTop") == 0, panel.evaluate("e => e.scrollTop")
        assert near(head.bounding_box()["y"], panel.bounding_box()["y"] + (1 if width >= 640 else 0), 1.5), (head.bounding_box(), panel.bounding_box())
        links = page.locator("[data-settings-nav] > div:last-child")
        assert links.evaluate("e => e.getBoundingClientRect().bottom") <= panel.bounding_box()["y"] + panel.bounding_box()["height"] + 1
        if SHOTS:
            page.screenshot(path=str(SHOTS / f"settings-{lang}-{width}x{height}.png"))
        # 検索していないときの Esc は設定の窓を閉じ、開く前にいた入力欄へ戻る
        nav.locator(".settings-page-links button").first.focus()
        page.keyboard.press("Escape")
        page.locator(".settings-panel").wait_for(state="detached")
        page.wait_for_function("el => el === document.activeElement", arg=typing.element_handle())
        # 開いてすぐ（どこも押さずに）Esc を押しても閉じて、入力欄へ戻る
        page.keyboard.press("Control+,")
        page.locator(".settings-panel").wait_for()
        page.keyboard.press("Escape")
        page.locator(".settings-panel").wait_for(state="detached")
        page.wait_for_function("el => el === document.activeElement", arg=typing.element_handle())
        # 入力のヒントを開いたまま設定を開いても、最初の Esc は設定が受け取る
        tips = page.get_by_role("button", name="入力のヒント" if lang == "ja" else "Typing tips").first
        if tips.is_visible():
            tips.click()
            page.keyboard.press("Control+,")
            page.locator(".settings-panel").wait_for()
            nav.locator(".settings-page-links button").first.focus()
            page.keyboard.press("Escape")
            page.locator(".settings-panel").wait_for(state="detached")
        else:
            print(f"判定不能 settings_frame {lang} {width}x{height}: 入力のヒントのボタンが見えない", flush=True)
        # 開いたまま窓の幅を変えても（検索の欄や虫眼鏡が隠れても）、Esc は設定に届く
        page.keyboard.press("Control+,")
        page.locator(".settings-panel").wait_for()
        page.wait_for_function("() => !!document.activeElement?.closest('.settings-panel')")
        page.set_viewport_size({"width": 700 if width >= 768 else 1000, "height": height})
        page.wait_for_function("() => !!document.activeElement?.closest('.settings-panel') && document.activeElement.getClientRects().length > 0")
        page.keyboard.press("Escape")
        page.locator(".settings-panel").wait_for(state="detached")
        page.set_viewport_size({"width": width, "height": height})
        assert not errors, errors
    print(f"OK settings_frame {lang} {width}x{height}", flush=True)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for lang in ("ja", "en"):
                for width, height in CASES:
                    verify(browser, lang, width, height)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
