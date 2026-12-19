"""開発ページと履歴の一覧を確認。通信先はテスト用の画面内に閉じる。"""
import json
from playwright.sync_api import expect, sync_playwright
from verify_chat_recovery import BRIDGE, URL, route, seed
from verify_browser_quote import TEST as BROWSER

TEST = BROWSER + """
        case "preview_services": {
          window.checked ??= [];
          window.checked.push(args.origins);
          if (args.origins.length!==1 || args.origins[0]!=="http://localhost:3040") throw Error("origin");
          return window.offline ? [] : args.origins;
        }
"""


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 820}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", "switch (cmd) {" + TEST))
        ctx.set_default_timeout(12000)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        field = page.locator("[data-boss-composer]").first
        field.fill("Draft")
        page.locator("[data-toggle-web]:visible").first.click()
        addr = page.locator("[data-web-address]:visible").first
        expect(page.locator("[data-web-places]")).to_be_visible()
        expect(page.locator("[data-web-place]")).to_have_count(0)
        addr.fill("http://localhost:3040/example?tab=only-here#tip")
        addr.press("Enter")
        history = page.locator("[data-web-history]")
        page.locator("[data-web-pick]").wait_for()
        history.click()
        expect(page.locator("[data-recent-pages]")).to_have_text("http://localhost:3040/example")
        expect(page.locator("[data-live-sites]")).to_have_text("http://localhost:3040")
        page.evaluate("window.offline=true")
        page.locator("[data-web-refresh-places]").click()
        expect(page.locator("[data-live-sites]")).to_have_count(0)
        page.wait_for_function("window.checked.length>=2")
        page.locator("[data-recent-pages] button").click()
        expect(page.locator("[data-web-places]")).to_have_count(0)
        expect(addr).to_have_value("http://localhost:3040/example")
        addr.fill("https://example.test/invite/test")
        addr.press("Enter")
        expect(addr).to_have_value("https://example.test/invite/test")
        history.click()
        expect(page.locator("[data-recent-pages]")).to_have_text("http://localhost:3040/example")
        page.locator("[data-web-forget-places]").click()
        expect(page.locator("[data-web-place]")).to_have_count(0)
        history.click()
        page.locator("[data-web-more]").click()
        page.locator("[data-web-profile]").select_option("private")
        page.locator("[data-web-switch]").click()
        expect(page.locator("[data-web-places]")).to_have_count(0)
        addr.fill("http://localhost:3040/private")
        addr.press("Enter")
        page.locator("[data-web-pick]").wait_for()
        expect(history).to_have_count(0)
        page.locator("[data-web-profile]").select_option("default")
        page.locator("[data-web-switch]").click()
        expect(page.locator("[data-web-places]")).to_be_visible()
        expect(page.locator("[data-web-place]")).to_have_count(0)
        assert page.evaluate("window.checked.every(x=>JSON.stringify(x)===JSON.stringify(['http://localhost:3040']))")
        assert not page.evaluate("window.sent.includes('agent_send')")
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        app = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                verify(app, language, size)
        app.close()
