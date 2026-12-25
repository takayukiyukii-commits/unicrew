"""設定の「自分の端末」「対応済みの会話」から、それぞれの画面へ移れることを配布用の画面で確かめる。

- 「対応済みの会話」は、会話の一覧が数えた件数を出し、押すと設定を閉じて一覧の「対応済み」の束を開き、その見出しへフォーカスを移す
  （一覧をしまっていても出す）。対応済みが無いときは押せず、「いまはありません」と出す
  一覧で探している文字は消す。対応済みがいま開いている会話だけなら、その会話の行へ移る
- 「自分の端末」は、押すと設定を閉じて端末をつなぐ画面を開く
- ほかの画面が手前にある所からも同じに移る：ターミナルの画面・重ねた右欄・細い窓で重ねたファイル一覧。
  押した直後に利用者が入力欄を押したら、そのフォーカスを奪わない
通信と実アプリへの操作は行わない。
"""
import json
import sys
import time

from verify_chat_recovery import BRIDGE, RUN, URL, VERSION, route, sync_playwright
from verify_list_titles import seed as list_seed


def seed(lang, handled):
    data = list_seed(lang)
    now = int(time.time() * 1000)
    for chat in json.loads(data["unicrew.offices.v1"]):
        if chat["id"] in handled:
            key = "unicrew.chat-list.v1." + json.dumps([chat["id"], chat["createdAt"]], separators=(",", ":"))
            data[key] = json.dumps({"position": {"mode": "archived", "at": now}})
    return data


def open_section(page, sec):
    page.keyboard.press("Control+,")
    page.locator(".settings-panel").wait_for()
    link = page.locator(f'[data-settings-page="{sec}"]')
    if not link.is_visible():
        link = page.locator(f'[data-settings-page="{sec}"]:visible')
    link.first.click()
    page.locator(f'[data-settings-sec="{sec}"]:not([hidden])').wait_for()


def verify(browser, lang, width, handled, searching=False):
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 860}, service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(seed(lang, handled))))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if searching:
            # 一覧で探している途中から来ても、束を開いて見出しへ移る
            if not page.locator(".crew-list-search input:visible").count():
                page.keyboard.press("Control+b")
            page.locator(".crew-list-search input:visible").first.fill("zzz-no-match")
        # 一覧をしまっておく（設定から来たら出し直すことを確かめる）
        if page.locator(".crew-project:visible").count() or searching:
            page.keyboard.press("Control+b")
            page.wait_for_function("() => !document.querySelector('.crew-project') || ![...document.querySelectorAll('.crew-project')].some(e => e.getClientRects().length)")

        open_section(page, "archive")
        sec = page.locator('[data-settings-sec="archive"]')
        button = sec.get_by_test_id("setting-archiveOpen")
        count = sec.locator("#archive-count").inner_text().strip() if sec.locator("#archive-count").count() else ""
        if searching:
            # 探している間は一覧が数えられないので件数は出さず、押せるままにする
            assert count == "", count
            assert button.is_enabled()
            button.click()
            page.locator(".settings-panel").wait_for(state="detached")
            head = page.locator('.crew-projects [data-folder="archived"]:visible').first
            head.wait_for()
            page.wait_for_function("e => e === document.activeElement", arg=head.element_handle())
            assert page.locator(".crew-list-search input").first.input_value() == "", "探していた文字が残った"
            assert head.get_attribute("aria-expanded") == "true", "探している途中から来て、対応済みの束が開いていない"
            shown = page.locator(".crew-project:visible [data-row-title]").all_inner_texts()
            for title in ("Fix the footer", "MY OWN TITLE"):
                assert title in shown, (title, shown)
        elif handled == ("demo",):
            # 対応済みがいま開いている会話だけ：束の見出しは出ないので、その会話の行へ移る
            assert count == ("いま 1 件あります。" if lang == "ja" else "1 right now."), count
            button.click()
            page.locator(".settings-panel").wait_for(state="detached")
            row = page.locator('.crew-projects .crew-project[aria-current="page"]:visible').first
            row.wait_for()
            page.wait_for_function("e => e === document.activeElement", arg=row.element_handle())
        elif handled:
            want = (f"いま {len(handled)} 件あります。" if lang == "ja" else f"{len(handled)} right now.")
            assert count == want, (count, want)
            assert button.is_enabled()
            button.click()
            page.locator(".settings-panel").wait_for(state="detached")
            head = page.locator('.crew-projects [data-folder="archived"]:visible').first
            head.wait_for()
            assert head.get_attribute("aria-expanded") == "true", "対応済みの束が開いていない"
            page.wait_for_function("e => e === document.activeElement", arg=head.element_handle())
            shown = page.locator(".crew-project:visible [data-row-title]").all_inner_texts()
            for title in ("Fix the footer", "MY OWN TITLE"):
                assert title in shown, (title, shown)
        else:
            assert count == ("いまはありません。" if lang == "ja" else "None right now."), count
            assert button.is_disabled(), "対応済みが無いのに押せる"
            page.keyboard.press("Escape")
            page.locator(".settings-panel").wait_for(state="detached")

        open_section(page, "devices")
        page.locator('[data-settings-sec="devices"]').get_by_test_id("setting-devicesOpen").click()
        page.locator(".settings-panel").wait_for(state="detached")
        page.locator("dialog[data-device-panel][open]").wait_for()
        assert not errors, errors
    return f"{lang} {width} {'searching ' if searching else ''}{'handled ' + ','.join(handled) if handled else 'none'}"


def to_archive(page):
    open_section(page, "archive")
    page.locator('[data-settings-sec="archive"]').get_by_test_id("setting-archiveOpen").click()
    page.locator(".settings-panel").wait_for(state="detached")
    head = page.locator('.crew-projects [data-folder="archived"]:visible').first
    head.wait_for()
    page.wait_for_function("e => e === document.activeElement", arg=head.element_handle())
    assert head.get_attribute("aria-expanded") == "true", "対応済みの束が開いていない"
    return head


def verify_path(browser, lang, case):
    """ほかの画面が手前にある所から「会話の一覧で開く」を押す道（ターミナル・重ねた右欄・重ねたファイル一覧・押した直後の操作）。"""
    errors = []
    width = {"files": 640, "side": 1000, "terminal": 1000, "quick": 1000}[case]
    with browser.new_context(locale=lang, viewport={"width": width, "height": 860}, service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(seed(lang, ("job", "mine")))))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if case == "files":
            # 細い窓で重ねたファイル一覧を開いておく → 移ったら閉じる
            page.locator("[data-toggle-files]:visible").first.click()
            page.locator(".crew-files-backdrop").wait_for()
            to_archive(page)
            assert not page.locator(".crew-files-backdrop").count(), "重ねたファイル一覧が残った"
        elif case == "side":
            # 一覧をしまい、右欄を重ねておく → 移ったら右欄を閉じ、一覧を出す
            page.keyboard.press("Control+b")
            page.wait_for_function("() => ![...document.querySelectorAll('.crew-project')].some(e => e.getClientRects().length)")
            page.locator("[data-toggle-side]:visible").first.click()
            page.locator('.unicrew-side[data-overlay="true"]').wait_for()
            to_archive(page)
            assert not page.locator('.unicrew-side[data-overlay="true"]').count(), "重ねた右欄が残った"
        elif case == "terminal":
            # ターミナルの画面から → 会話の画面へ戻って一覧の束へ移る
            page.keyboard.press("Control+k")
            box = page.locator('[role="dialog"] input:visible').first
            box.wait_for()
            box.fill("ターミナル" if lang == "ja" else "terminal")
            page.keyboard.press("Enter")
            page.wait_for_function("() => !document.querySelector('[data-boss-composer]') || ![...document.querySelectorAll('[data-boss-composer]')].some(e => e.getClientRects().length)")
            to_archive(page)
            page.locator("[data-boss-composer]:visible").first.wait_for()
        else:
            # 一覧をしまった所から押し、すぐ入力欄を押す → 利用者が移したフォーカスを奪わない
            page.keyboard.press("Control+b")
            page.wait_for_function("() => ![...document.querySelectorAll('.crew-project')].some(e => e.getClientRects().length)")
            open_section(page, "archive")
            page.locator('[data-settings-sec="archive"]').get_by_test_id("setting-archiveOpen").click()
            page.locator(".settings-panel").wait_for(state="detached")
            page.locator("[data-boss-composer]:visible").first.click()
            page.wait_for_timeout(3500)
            inside = page.evaluate("() => document.activeElement?.hasAttribute('data-boss-composer')")
            assert inside, ("押した直後に移したフォーカスが奪われた", page.evaluate("() => document.activeElement?.outerHTML.slice(0, 160)"))
        assert not errors, errors
    return f"{lang} {case}"


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for lang in ("ja", "en"):
                for case in ("files", "side", "terminal", "quick"):
                    print("OK settings_entries path", verify_path(browser, lang, case), flush=True)
            for lang in ("ja", "en"):
                for width in (1360, 420):
                    for handled in (("job", "mine"), ("demo",), ()):
                        print("OK settings_entries", verify(browser, lang, width, handled), flush=True)
                    print("OK settings_entries", verify(browser, lang, width, ("job", "mine"), searching=True), flush=True)
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main())
