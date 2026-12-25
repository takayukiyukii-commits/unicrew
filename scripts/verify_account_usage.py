"""利用枠は本人が指定した接続だけをその都度確認し、既存の会話と再開予定を変えない。"""
import json
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright

MOCK = """
      window.quotaCalls ??= [];
      switch (cmd) {
        case "cli_profiles": return [
          {id:'a'.repeat(64),name:"East",provider:"codex",custom:false},
          {id:'b'.repeat(64),name:"GCP",provider:"antigravity",billing:"platform",custom:false},
          {id:'c'.repeat(64),name:"Claude",provider:"claude",custom:false}
        ];
        case "account_usage":
          quotaCalls.push(args);
          if(window.cancelCheck) throw "QUOTA_CANCELLED";
          if(window.invalid) return [{remaining:101}];
          if(args.provider==="antigravity") return [{remaining:76.56,account:"PRIVATE_QA"}];
          return [{remaining:32.5,minutes:300,resetsAt:Date.now()+7200000},
                  {remaining:98,minutes:10080,resetsAt:Date.now()+86400000}];
"""


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", MOCK)
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(12000)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        before = page.evaluate("k=>JSON.parse(localStorage.getItem(k))", RUN + "demo")
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile = page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("usage")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "使用量と単価" if lang == "ja" else "Usage and prices", exact=True).first.click()
        summary = page.get_by_test_id("setting-deviceUsage").first
        summary.click()
        check = page.locator("[data-usage-check]:visible").first
        picker = check.locator("select")
        expect(picker.locator("option")).to_have_count(3)
        assert not page.evaluate("quotaCalls.length")
        assert "GCP" not in check.inner_text()
        meter = check.locator("progress")
        button = check.get_by_role("button")
        picker.select_option("a"*64)
        button.click()
        expect(meter).to_have_count(2)
        expect(meter.first).to_have_attribute("value", "32.5")
        # 設定の画面はトグル（role=switch）にした（0.10.2）
        check.get_by_role("switch").uncheck()
        expect(meter.first).to_have_attribute("value", "67.5")
        picker.select_option("antigravity")
        expect(meter).to_have_count(0)
        button.click()
        check.get_by_role("switch").check()
        expect(meter).to_have_attribute("value", "76.56")
        assert "PRIVATE_QA" not in check.inner_text()
        assert page.evaluate("JSON.parse(JSON.stringify(quotaCalls.slice(0,2)))") == [
            {"provider": "codex", "id": "a"*64}, {"provider": "antigravity"}]
        summary.click()
        expect(page.locator("[data-usage-check]")).to_have_count(0)
        summary.click()
        expect(meter).to_have_count(0)
        expect(picker).to_have_value("codex")
        page.evaluate("window.cancelCheck=true")
        button.click()
        page.wait_for_function("quotaCalls.length===3")
        expect(check.get_by_role("alert")).to_have_count(0)
        expect(meter).to_have_count(0)
        page.evaluate("window.cancelCheck=false;window.invalid=true")
        button.click()
        expect(check.get_by_role("alert")).to_be_visible()
        expect(meter).to_have_count(0)
        assert page.evaluate("quotaCalls.length") == 4
        after = page.evaluate("k=>JSON.parse(localStorage.getItem(k))", RUN + "demo")
        for key in ("log", "limits", "limitWait", "pending"):
            assert before.get(key) == after.get(key), key
        assert not page.evaluate("JSON.stringify(localStorage).includes('PRIVATE_QA')")
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for language in ("ja", "en"):
                for view in (1360, 420):
                    verify(browser, language, view)
        finally:
            browser.close()
