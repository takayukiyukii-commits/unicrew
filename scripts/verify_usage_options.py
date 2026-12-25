"""使用量の保持と絞り込み・別名を、試験用の明細だけで確かめる。"""
import json
import time
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright

PREF = "unicrew.usage-options.v1"


def open_report(page, lang):
    page.locator("[data-boss-composer]:visible").first.wait_for()
    page.keyboard.press("Control+,")
    page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
    mobile = page.locator(".settings-mobile-page:visible")
    if mobile.count():
        mobile.select_option("usage")
    else:
        page.locator(".settings-page-links:visible").get_by_role("button", name=
            "使用量と単価" if lang == "ja" else "Usage and prices", exact=True).first.click()
    page.get_by_test_id("setting-deviceUsage").first.click()
    page.locator("[data-usage-options] > summary").click()


def verify(browser, lang, width):
    data, main = seed(lang, None)
    at = int(time.time()*1000)-1500
    old = at-3*86400000
    entries = [dict(provider="codex", selection="gpt-6.3-astra", at=at, input=100, output=11,
                    usd=None, cache=dict(read=40, write=0)),
               dict(provider="qwen", selection="qwen:demo(openai)", at=at, input=200, output=22, usd=1.234),
               dict(provider="claude", model="haiku", at=old, input=100, output=33, usd=None),
               dict(at=old, input=300, output=44, usd=None)]
    data[RUN+"demo"] = json.dumps(dict(main, history=entries))
    data["unicrew.prices.v1"] = json.dumps(dict(cursor=dict(input=3, output=5, read=1)))
    data["unicrew.sendAnonymousUsage"] = "0"
    bridge = BRIDGE.replace("DATA", json.dumps(data))
    with browser.new_context(locale=lang, viewport={"width": width, "height": 910}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(11000)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        open_report(page, lang)
        panel = page.locator("[data-usage-options]")
        keep = panel.locator("[data-usage-keep]")
        select = panel.locator("[data-usage-selection]")
        use = panel.locator("[data-usage-filter]")
        alias = panel.locator("[data-usage-alias]")
        save = panel.locator("[data-usage-save]")
        total = page.locator("[data-usage-total]")
        expect(total).to_contain_text("700")
        select.select_option("|")
        expect(alias).to_have_count(0)
        select.select_option("codex|gpt-6.3-astra")
        use.select_option("include")
        alias.select_option("cursor")
        keep.select_option("1")
        page.evaluate("window.rejectChange=true")
        save.click()
        page.wait_for_function("window.dialogs===1")
        assert page.evaluate("k=>localStorage.getItem(k)", PREF) is None
        expect(total).to_contain_text("700")
        page.evaluate("window.rejectChange=false")
        save.click()
        page.wait_for_function("k=>JSON.parse(localStorage[k]||'null')?.days===1", arg=PREF)
        expect(total).to_contain_text("100")
        expect(total).to_contain_text("$0.000275")
        expect(total).not_to_contain_text("1.234")
        select.select_option("qwen|qwen:demo(openai)")
        use.select_option("include")
        alias.select_option("cursor")
        save.click()
        expect(total).to_contain_text("300")
        expect(total).to_contain_text("1.234")
        expect(total).to_contain_text("$0.000275")
        assert page.evaluate("window.dialogs===2")
        page.reload()
        open_report(page, lang)
        expect(total).to_contain_text("300")
        by_model = page.locator("[data-usage-models]")
        by_model.locator("summary").click()
        rows = by_model.locator("[data-usage-row]")
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text("gpt-6.3-astra")
        expect(rows.first).to_contain_text("demo(openai)")
        expect(rows.first).to_contain_text("$0.000275")
        keep.select_option("30")
        page.evaluate("""k=>{localStorage.setItem(k,JSON.stringify({days:7,rules:[]}));
          window.dispatchEvent(new StorageEvent('storage',{key:k}));}""", PREF)
        expect(panel.get_by_role("alert")).to_be_visible()
        expect(save).to_be_disabled()
        panel.locator("[data-usage-discard]").click()
        expect(keep).to_have_value("7")
        expect(rows).to_have_count(4)
        select.select_option("codex|gpt-6.3-astra")
        use.select_option("exclude")
        save.click()
        expect(total).to_contain_text("600")
        panel.locator("[data-usage-reset]").click()
        save.click()
        page.wait_for_function("k=>localStorage.getItem(k)===null", arg=PREF)
        expect(total).to_contain_text("700")
        state = page.evaluate("k=>JSON.parse(localStorage[k])", RUN+"demo")
        assert state["history"] == entries and state["log"][0]["text"] == "Old question"
        assert not page.evaluate("window.sent.length") and not errors, errors
        print(lang, width, "usage: cancel, apply, aliases, stale, restore", flush=True)


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                verify(browser, language, size)
        browser.close()
