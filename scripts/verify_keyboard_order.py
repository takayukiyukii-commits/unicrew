"""右欄と音声入力の順番を、外部接続や録音をせず配布画面で確認する。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright


def choose(page, lang, section, ja, en):
    mobile = page.locator(".settings-mobile-page:visible")
    if mobile.count():
        mobile.select_option(section)
    else:
        page.locator(".settings-page-links:visible").get_by_role("button", name=
            ja if lang == "ja" else en, exact=True).first.click()


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    data["unicrew.sendAnonymousUsage"] = "0"
    settings = dict(authMode="subscription", sideTabs=dict(hidden=["changes"]),
                    voiceMicrophones=[dict(kind="default"), dict(kind="device", deviceId="qa-mic", label="QA Mic")])
    data["unicrew.settings.v2"] = json.dumps(settings)
    with browser.new_context(locale=lang, viewport={"width":width, "height":920}, service_workers="block") as ctx:
        errors = []
        ctx.route("**/*", route)
        ctx.add_init_script("""Object.defineProperty(navigator, 'mediaDevices',
        {value:{enumerateDevices:async()=>[],getUserMedia(){window.openedMic=true;throw Error('capture')}}});
        """ + BRIDGE.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.set_default_timeout(10000)
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        choose(page, lang, "organization", "仕事の整理", "Organize work")
        side = page.locator("[data-side-tabs]")
        handles = side.locator("[data-order-handle]")
        expect(handles).to_have_count(6)
        tabs = lambda: side.locator('[data-move$=":up"]').evaluate_all(
            "els=>els.map(e=>e.dataset.move.split(':')[0])")
        saved = lambda: page.evaluate("JSON.parse(localStorage['unicrew.settings.v2'])")
        initial = ["deliveries", "changes", "notices", "inbox", "assignments", "threads"]
        assert tabs() == initial
        key = page.keyboard.press
        handles.first.focus()
        key("Space")
        key("ArrowDown")
        key("ArrowDown")
        expect(handles.nth(2)).to_be_focused()
        expect(handles.nth(2)).to_have_attribute("aria-pressed", "true")
        assert tabs()[:3] == ["changes", "notices", "deliveries"]
        assert saved()["sideTabs"] == settings["sideTabs"]
        key("Escape")
        expect(handles.first).to_be_focused()
        assert tabs() == initial and saved()["sideTabs"] == settings["sideTabs"]
        key("Enter")
        key("End")
        expect(handles.last).to_be_focused()
        key("Space")
        expect(handles.last).to_have_attribute("aria-pressed", "false")
        expect(handles.last).to_be_focused()
        reordered = initial[1:] + initial[:1]
        assert tabs() == reordered and saved()["sideTabs"] == dict(hidden=["changes"], order=reordered)
        expect(side.locator('[data-move="deliveries:down"]')).to_have_attribute("aria-disabled", "true")
        key("Space")
        key("Home")
        key("Tab")
        expect(side.locator('[aria-pressed="true"]')).to_have_count(0)
        assert tabs() == reordered and saved()["sideTabs"]["order"] == reordered
        choose(page, lang, "audio", "音声入力と読み上げ", "Voice input & read aloud")
        page.get_by_test_id("setting-voiceMicrophones").click()
        mic = page.locator("[data-mic-order]")
        picks = mic.locator("[data-order-handle]")
        expect(picks).to_have_count(2)
        picks.last.focus()
        key("Space")
        key("ArrowUp")
        expect(picks.first).to_be_focused()
        expect(mic.locator("li").first).to_contain_text("QA Mic")
        assert saved()["voiceMicrophones"] == settings["voiceMicrophones"]
        key("Escape")
        expect(picks.last).to_be_focused()
        key("Space")
        key("Home")
        key("Enter")
        expect(picks.first).to_be_focused()
        assert saved()["voiceMicrophones"] == settings["voiceMicrophones"][::-1]
        assert saved()["sideTabs"]["order"] == reordered
        assert not page.evaluate("window.openedMic") and not errors, errors
        print(lang, width, "keys, focus, undo, save × 2", flush=True)


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                verify(browser, language, size)
        browser.close()
