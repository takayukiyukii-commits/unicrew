"""関連フォルダの操作と主担当へ届く起動条件を、架空のプロジェクトで確認する。"""
import json
from playwright.sync_api import expect, sync_playwright
from verify_chat_recovery import BRIDGE, URL, route, seed

KEY = "unicrew.project.preferences.v1.repositories.windows:d:/fixture"
PATH = "D:/notes/shared"


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    data[KEY] = json.dumps({"folders": [{"path": PATH, "identity": "a"*64, "shared": "b"*64}]})
    script = BRIDGE.replace("DATA", json.dumps(data)).replace("window.dialogs =", """
          window.sharedWarning = JSON.stringify(args).includes('D:/notes/shared');
          window.dialogs =""").replace("window.sent.push(cmd);", """
          if (cmd === "agent_start") window.startedWith = args.req.system_prompt;
          window.sent.push(cmd);""")
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840},
                             service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(script)
        ctx.set_default_timeout(12000)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        field = page.locator("[data-boss-composer]:visible").first
        field.wait_for()
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile = page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("project")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "プロジェクト" if lang == "ja" else "Project", exact=True).first.click()
        page.get_by_test_id("setting-projectRepositories").click()
        check = page.locator("[data-repository-paths]")
        expect(check).not_to_be_checked()
        page.evaluate("window.rejectChange=true")
        check.click()
        page.wait_for_function("window.dialogs===1 && window.sharedWarning")
        expect(check).not_to_be_checked()
        page.evaluate("window.rejectChange=false")
        check.click()
        expect(check).to_be_checked()
        check.click()
        expect(check).not_to_be_checked()
        assert page.evaluate("window.dialogs") == 2
        check.click()
        expect(check).to_be_checked()
        page.keyboard.press("Escape")
        page.reload()
        field.fill("List my folders")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("window.startedWith !== undefined")
        text = page.evaluate("window.startedWith")
        assert PATH in text and "a"*64 not in text and "b"*64 not in text
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        app = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                verify(app, language, size)
        app.close()
