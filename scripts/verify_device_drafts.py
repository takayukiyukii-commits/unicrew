"""ウィンドウを作り直し、PCの下書きと窓だけに残る内容を分けて確かめる。"""
import json

from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width):
    errors = []
    data, _ = seed(lang, None)
    with browser.new_context(locale=lang, viewport={"width": width, "height": 880}, service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))

        def fresh():
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(URL)
            field = page.locator("[data-boss-composer]:visible").first
            field.wait_for()
            return page, field

        def change(page, value):
            page.keyboard.press("Control+,")
            page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
            mobile = page.locator(".settings-mobile-page:visible")
            if mobile.count():
                mobile.select_option("privacy")
            else:
                page.locator(".settings-page-links:visible").get_by_role("button", name=
                    "プライバシーと合言葉" if lang == "ja" else "Privacy & keys", exact=True).first.click()
            setting = page.get_by_test_id("setting-rememberDrafts")
            assert setting.is_checked() != value
            setting.set_checked(value)
            page.wait_for_function("v=>!!JSON.parse(localStorage['unicrew.settings.v2']).rememberDrafts===v", arg=value)
            page.locator(".settings-overlay").get_by_role("button", name="閉じる" if lang == "ja" else "Close", exact=True).last.click()
            setting.wait_for(state="hidden")

        page, field = fresh()
        field.fill("Current window only")
        expect(field).to_have_value("Current window only")
        page.close()
        page, field = fresh()
        expect(field).to_have_value("")
        change(page, True)
        field.fill("Draft on this PC")
        page.wait_for_function("Object.keys(localStorage).some(k=>k.startsWith('unicrew.chatDraft.v1.'))")
        page.close()
        page, field = fresh()
        expect(field).to_have_value("Draft on this PC")
        if not page.locator(".crew-project:visible").count():
            page.keyboard.press("Control+b")
        expect(page.locator("[data-has-draft]:visible").first).to_have_text("下書き" if lang == "ja" else "Draft")
        if width < 600:
            page.keyboard.press("Escape")
        field.fill("secret: QA_PRIVATE")
        page.wait_for_function("!Object.keys(localStorage).some(k=>k.startsWith('unicrew.chatDraft.v1.'))")
        assert page.evaluate("!JSON.stringify(localStorage).includes('QA_PRIVATE')")
        assert page.evaluate("!JSON.stringify(sessionStorage).includes('QA_PRIVATE')")
        page.close()
        page, field = fresh()
        expect(field).to_have_value("")
        put = page.get_by_role("button", name="脇に置く" if lang == "ja" else "Set aside", exact=True)
        for n in range(6):
            field.fill("QA draft "+str(n))
            put.click()
            expect(field).to_have_value("" if n < 5 else "QA draft 5")
        values = page.evaluate("JSON.parse(localStorage['unicrew.office.stash.v1.demo']).map(v=>v.text)")
        assert values == ["QA draft "+str(n) for n in reversed(range(5))]
        change(page, False)
        assert page.evaluate("!Object.keys(localStorage).some(k=>k.startsWith('unicrew.chatDraft.v1.'))")
        assert not page.evaluate("window.sent.includes('agent_send')")
        page.close()
        page, field = fresh()
        expect(field).to_have_value("")
        assert page.evaluate("JSON.parse(localStorage['unicrew.office.stash.v1.demo']).length===5")
        assert not errors, errors
        print(lang, width, "drafts OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for viewport in (1360, 420):
                verify(browser, language, viewport)
        browser.close()
