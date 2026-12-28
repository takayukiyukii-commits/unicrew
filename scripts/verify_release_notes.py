"""一つ前の版の記録からの更新。同意を増やさず、読めなかったお知らせを既読にしない。"""
import json
from verify_chat_recovery import BRIDGE, OUT, REPLY, RUN, URL, VERSION, expect, route, seed, sync_playwright


def verify(browser, lang, width, fail_once, old="0.12.4"):
    assert old != VERSION
    data, _ = seed(lang, None)
    key = "unicrew.lastSeenVersion"
    data[key] = old
    seen = []
    ext = ".en.md" if lang == "en" else ".md"
    expected = URL + "/whatsnew/" + VERSION + ext
    assert (OUT / "whatsnew" / (VERSION + ext)).is_file()

    def serve(request):
        if request.request.url.startswith(URL + "/whatsnew/"):
            seen.append(request.request.url)
            if fail_once and len(seen) == 1:
                request.fulfill(status=503, body="unavailable")
                return
        route(request)

    with browser.new_context(locale=lang, viewport={"width": width, "height": 768},
                             service_workers="block") as ctx:
        ctx.route("**/*", serve)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_default_timeout(16000)
        page.goto(URL)
        card = page.locator("dialog[data-release-notes][open]")
        if fail_once:
            expect(card).to_contain_text("見つかりません" if lang == "ja" else "not found")
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)
            assert page.evaluate("key=>localStorage.getItem(key)", key) == old
            page.reload()
        expect(card).to_have_attribute("data-release-notes", VERSION)
        # 版ごとに中身が変わるので、出すはずのお知らせの最初の見出しで確かめる（版を上げるたびに書き換えない）
        notes = (OUT / "whatsnew" / (VERSION + ext)).read_text(encoding="utf-8").splitlines()
        expect(card).to_contain_text(next(line[3:].strip() for line in notes if line.startswith("## ")))
        assert card.evaluate("(x)=>x.contains(document.activeElement)&&x.scrollWidth<=x.clientWidth+1")
        assert page.evaluate("key=>localStorage.getItem(key)", key) == old
        card.locator("button").last.click()
        assert page.evaluate("key=>localStorage.getItem(key)", key) == VERSION
        page.reload()
        page.locator("[data-boss-composer]").first.wait_for()
        expect(card).to_have_count(0)
        assert seen == [expected] * (2 if fail_once else 1)
        assert page.evaluate("key=>JSON.parse(localStorage.getItem(key)).log[1].text", RUN+"demo") == REPLY
        assert page.evaluate("sent.filter(x=>x==='agent_send').length") == 0 and not errors
        print(old, lang, width, "retry" if fail_once else "update", "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for language in ["ja","en"]:
            for size in [1360,390]:
                for retry in [False,True]:
                    for previous in ("0.10.0", "0.11.0", "0.12.0", "0.12.1", "0.12.2", "0.12.3", "0.12.4"):
                        verify(browser, language, size, retry, previous)
        browser.close()
