"""Tailscaleは任意で選ぶ。名前の確認と許可前には接続先を送らない。"""
import json

from verify_owner_link import ACTIONS, BRIDGE, HOST, URL, expect, route, seed, sync_playwright

NAME = "pc-3.sample-room.ts.net:28443"


def verify(browser, lang, width):
    errors = []
    data, _ = seed(lang, None)
    actions = ACTIONS.replace("installed:true", "installed:false").replace(
        "case 'share':", """
            case 'tailInfo':
              if (window.fail)throw window.fail;
              return 'pc-3.sample-room.ts.net:28443';
            case 'share':
              window.sharedName=r.tail;
              if(r.tail!=='pc-3.sample-room.ts.net:28443')throw Error("name");
        """)
    bridge = BRIDGE.replace("window.sent = [];", "window.sent = [];" + HOST).replace(
        "switch (cmd) {", "switch(cmd) {" + actions).replace(
        "if (args.event === 'agent:event')",
        "if(args.event==='owner-link://request')receive=callbacks.get(args.handler);if (args.event === 'agent:event')")
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840}, service_workers="block") as ctx:
        ctx.set_default_timeout(16000)
        ctx.route("**/*", route)
        ctx.add_init_script(bridge.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        panel = page.locator("[data-device-panel]")
        expect(page.locator("[data-boss-composer]").first).to_be_visible()
        page.keyboard.press("Control+Shift+p")
        palette = page.locator("[data-command-palette] input")
        palette.fill("自分の端末をつなぐ" if lang == "ja" else "Connect my devices")
        palette.press("Enter")
        page.locator("[data-device-name]").fill("QA PC")
        panel.locator("button[type=submit]").click()
        expect(page.locator("[data-pair-code]")).to_have_text("04860552")
        page.evaluate("window.phase='matched'")
        expect(page.locator("[data-pair-code]")).to_have_text("680045", timeout=8500)
        page.locator("[data-device-confirm]").click()
        page.locator("[data-device-advanced] > summary").click()
        toggle = panel.locator("[data-tail-toggle]")
        expect(toggle).not_to_be_checked()
        expect(panel.locator("[data-device-install]")).to_be_visible()
        assert "tailInfo" not in page.evaluate("window.ownerActions")
        toggle.check()
        expect(panel.locator("[data-device-install]")).to_have_count(0)
        start = panel.locator("[data-device-start]")
        messages = set()
        for reason in ("OFF", "CERT", "BUSY"):
            page.evaluate("key=>window.fail='CONNECTION_TAIL_'+key", reason)
            panel.locator("[data-tail-check]").click()
            msg = panel.locator("[data-tail-error]")
            expect(msg).to_be_visible()
            messages.add(msg.inner_text())
            expect(start).to_have_count(0)
        assert len(messages) == 3
        page.evaluate("window.fail=undefined")
        panel.locator("[data-tail-check]").click()
        notice = panel.locator("[data-tail-disclosure]")
        expect(notice).to_contain_text(NAME)
        expect(notice).to_contain_text("公開記録" if lang == "ja" else "public record")
        assert "Cloudflare" not in panel.inner_text()
        assert "share" not in page.evaluate("window.ownerActions")
        page.evaluate("window.rejectChange=true")
        page.locator("[data-device-start]").click()
        page.wait_for_function("window.dialogs===1")
        assert "share" not in page.evaluate("window.ownerActions")
        page.evaluate("window.rejectChange=false")
        page.locator("[data-device-start]").click()
        expect(page.locator("[data-owner-preparing]")).to_be_visible()
        expect(page.locator("[data-device-stop]")).to_have_count(0)
        expect(page.locator("[data-device-allow]")).to_have_count(0)
        page.wait_for_function("typeof window.online==='function'")
        page.evaluate("window.online()")
        expect(panel.locator("[data-tail-live]")).to_contain_text(NAME)
        expect(panel.locator("[data-guest-invite]")).to_have_count(0)
        assert page.evaluate("window.sharedName") == NAME
        assert "install" not in page.evaluate("window.ownerActions")
        page.locator("[data-device-stop]").click()
        page.locator("[data-device-advanced] > summary").click()
        expect(toggle).to_have_count(1)
        expect(toggle).not_to_be_checked()
        expect(panel.locator("[data-device-install]")).to_have_count(1)
        assert NAME not in panel.inner_text()
        page.evaluate("window.limits={askOnly:true,remote:'view',outside:false};window.wake()")
        expect(toggle).to_have_count(0, timeout=8500)
        assert not errors, errors
        print(lang, width, "private sharing OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser, language, viewport)
        browser.close()
