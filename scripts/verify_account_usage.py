"""設定の「契約の利用枠の残り」は、そのページを開いている間だけ自動で聞き、会話と再開予定を変えない。"""
import json
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright

MOCK = """
      window.quotaCalls ??= [];
      switch (cmd) {
        case "claude_status": return {installed:true,logged_in:false,version:"2.1.252"};
        case "codex_status": return {installed:true,logged_in:true,version:"0.178.0"};
        case "antigravity_status": return {installed:false,logged_in:null,version:null};
        case "cli_profiles": return [
          {id:'a'.repeat(64),name:"East",provider:"codex",custom:false},
          {id:'b'.repeat(64),name:"GCP",provider:"antigravity",billing:"platform",custom:false},
        ];
        case "account_usage":
          quotaCalls.push(args);
          if(window.invalid) return [{remaining:101}];
          return [{remaining:98,minutes:10080,resetsAt:Date.now()+86400000,account:"PRIVATE_QA"},
                  {remaining:args.id ? 8 : 32.5,minutes:300,resetsAt:Date.now()+7200000}];
"""


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    ja = lang == "ja"
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", MOCK)
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(12000)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.clock.install()
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        before = page.evaluate("k=>JSON.parse(localStorage.getItem(k))", RUN + "demo")

        def show(section, name):
            mobile = page.locator(".settings-mobile-page:visible")
            if mobile.count():
                mobile.select_option(section)
            else:
                page.locator(".settings-page-links:visible").get_by_role("button", name=name, exact=True).first.click()

        usage = ("usage", "使用量と単価" if ja else "Usage and prices")
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        page.clock.fast_forward(6*60000)
        page.clock.fast_forward(6*60000)
        assert not page.evaluate("window.quotaCalls?.length"), "ほかのページで聞いている"
        show(*usage)
        check = page.locator("[data-usage-check]:visible")
        codex = check.locator("[data-quota-provider=codex]")
        expect(codex).to_have_count(2)
        expect(codex.first.locator("[role=meter]")).to_have_count(2)
        assert [m.get_attribute("aria-valuenow") for m in check.locator("[role=meter]").all()] == ["32.5", "98", "8", "98"]
        expect(codex.last.locator("bdi")).to_have_text("East")
        expect(codex.last.locator("[role=meter]").first).to_have_attribute("data-low", "true")
        # まだログインしていない AI は、理由だけ。従量の接続には聞かない
        expect(check.locator("[data-quota-provider=claude] [role=meter]")).to_have_count(0)
        expect(check.locator("[data-quota-provider=claude]")).to_contain_text("ログインすると" if ja else "Sign in")
        calls = page.evaluate("JSON.parse(JSON.stringify(quotaCalls))")
        assert sorted(calls, key=len) == [{"provider": "codex"}, {"provider": "codex", "id": "a"*64}], calls
        assert "PRIVATE_QA" not in check.inner_text()
        expect(check.locator("button")).to_have_count(0)

        # 「残り」を外すと、使った分に替わる
        page.get_by_test_id("setting-usageSpent").first.click()
        expect(codex.first.locator("[role=meter]").first).to_have_attribute("aria-valuenow", "67.5")

        # おかしい値が届いても出さない
        page.evaluate("window.invalid=true")
        page.clock.fast_forward(330_000)
        expect(codex.first.get_by_role("status")).to_be_visible()
        expect(codex.first.locator("[role=meter]").first).to_have_attribute("aria-valuenow", "67.5")

        # ほかのページへ移ると、聞かない
        show("general", "一般" if ja else "General")
        calls = page.evaluate("quotaCalls.length")
        page.clock.fast_forward(6*60000)
        page.clock.fast_forward(6*60000)
        assert page.evaluate("quotaCalls.length") == calls
        after = page.evaluate("k=>JSON.parse(localStorage.getItem(k))", RUN + "demo")
        for key in ("log", "limits", "limitWait", "pending"):
            assert before.get(key) == after.get(key), key
        assert not page.evaluate("JSON.stringify(localStorage).includes('PRIVATE_QA')")
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as p:
        for kind in ("chromium", "webkit"):
            browser = getattr(p, kind).launch()
            try:
                for language in ("ja", "en"):
                    for view in (1360, 420):
                        verify(browser, language, view)
            finally:
                browser.close()
