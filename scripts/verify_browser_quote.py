"""通常タブから確認した抜粋だけを下書きへ渡す。ページ側は verify_page_pick.py で検査する。"""
import json
from playwright.sync_api import expect, sync_playwright
from verify_chat_recovery import BRIDGE, URL, route, seed
from verify_preview_tools import COMMANDS

TEST = COMMANDS.split('case "inspect_page"')[0].replace(
    'if (!id.startsWith("ucp-"))', 'if (id.startsWith("ucp-"))'
).replace('if (r.profile!=="private") throw Error("profile");', '') + """
        case "pick_web_quote":
          if (args.url!==slots[args.id]?.url || args.id.startsWith("ucp-")) throw Error("tab");
          if (args.op==="stop") return {status:"stopped"};
          if (args.op==="start") {window.ticket=args.ticket;return {status:"waiting"};}
          if (window.ticket!==args.ticket) throw Error("selection");
          return {status:"picked", selector:"body > p:nth-of-type(2)", text:window.excerpt};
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
        addr.fill("https://example.test/demo?value=not-for-chat")
        addr.press("Enter")
        select = page.locator("[data-web-pick]")
        page.evaluate("window.excerpt='パスワード=QA_PROOF'")
        select.click()
        page.wait_for_function("window.ticket && !window.testClosed && !!document.querySelector('[data-web-picking] button')")
        page.wait_for_function("document.querySelector('[data-web-picking]')?.innerText.match(/Selection ended|選択を終了/)")
        expect(page.locator("[data-web-add]")).to_have_count(0)
        select.click()
        page.evaluate("window.excerpt='Selected copy'")
        select.click()
        expect(page.locator("[data-web-picking] blockquote")).to_contain_text("Selected copy")
        expect(field).to_have_value("Draft")
        page.locator("[data-web-add]").click()
        text = field.input_value()
        assert text.startswith("Draft\n\n> ") and "body > p:nth-of-type(2)" in text
        assert "> Selected copy" in text and "QA_PROOF" not in text and "not-for-chat" not in text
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
