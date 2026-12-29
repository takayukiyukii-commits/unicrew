"""配布画面で右境界を動かす。ブラウザーの子ビューと端末は模擬し、外部通信は遮断する。"""
import argparse
import json
import time
from pathlib import Path

from verify_browser_quote import TEST
from verify_change_review import MOCK
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

PLACED = "window.operations?.filter(op => op==='place' || op==='hide').at(-1)==='place'"


def fixture(lang):
    data, run = seed(lang, None)
    run["log"][0]["text"] = "2つの資料を並べて確認したいです。" if lang == "ja" else "Compare the two reports."
    run["log"][1]["text"] = ("右側に資料を開きました。気になる箇所を教えてください。"
                             if lang == "ja" else "The report is open on the right.")
    project = json.loads(data["unicrew.projects.v1"])[0]
    for index, chat in enumerate(project["conversations"]):
        title = (["活動レポート", "新商品の紹介"] if lang == "ja" else ["Monthly report", "Product page"])[index]
        chat.update(name=title, userTitle=title, updatedAt=int(time.time() * 1000) - index * 60000)
    data["unicrew.offices.v1"] = json.dumps(project["conversations"])
    data["unicrew.projects.v1"] = json.dumps([project])
    data[RUN + "demo"] = json.dumps(run)
    pages = TEST.replace('if (id.startsWith("ucp-")) throw Error("ordinary");', "")
    return BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", "switch (cmd) {" + pages + MOCK)


def bar(page, kind):
    return page.locator(f'[data-resize-pane="{kind}"]')


def width(pane):
    return pane.evaluate("el => el.offsetWidth")


def saved(page, key):
    return page.evaluate("key => JSON.parse(localStorage['unicrew.settings.v2']).rightPaneWidths?.[key] ?? null", key)


def start(page, kind, delta):
    handle = bar(page, kind)
    expect(handle).to_be_visible()
    pos = handle.bounding_box()
    x, y = pos["x"] + 5, pos["y"] + pos["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    expect(handle).to_have_attribute("data-dragging", "")
    page.mouse.move(x + delta, y, steps=5)
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")


def resize(page, kind, pane, delta):
    before, pref = width(pane), saved(page, kind)
    start(page, kind, delta)
    target = before - delta
    assert width(pane) == target and saved(page, kind) == pref, (kind, width(pane), target)
    page.mouse.up()
    assert saved(page, kind) == target
    expect(bar(page, kind)).to_have_attribute("aria-valuenow", str(target))
    assert not page.locator("body.resizing-right-pane").count()


def shot(page, folder, name):
    if folder:
        page.screenshot(path=folder / (name + ".png"), animations="disabled")


def open_web(page):
    page.locator("[data-toggle-web]:visible").first.click()
    addr = page.locator("[data-web-address]:visible").first
    addr.fill("https://example.test/report")
    addr.press("Enter")
    page.locator("[data-web-pane] [data-web-visible=true]").wait_for()
    page.wait_for_function(PLACED)


def browser(page, lang, folder):
    pane = page.locator(".unicrew-side")
    open_web(page)
    handle = bar(page, "web")
    expect(handle).to_have_accessible_name("右側の幅" if lang == "ja" else "Right pane width")
    expect(handle).to_have_attribute("aria-orientation", "vertical")
    # 本物の iframe を境界の先に置く。内容は合成し、WebView の位置変更は IPC の模擬で数える。
    page.locator("[data-web-pane] [data-web-area] > div").evaluate("""el => {
      const frame = document.createElement("iframe");
      frame.style.cssText = "border:none;width:100%;height:100%";
      frame.srcdoc = '<style>body{padding:7%;font:16px system-ui;color:#203b35}small{color:#477e71}p{padding:16px;background:#f0f5f2;border-radius:8px}</style>' +
        '<small>表示例　/　模擬ページ</small><h1>今月の活動レポート</h1><p>記事の確認　　12 件</p><p>画像の見直し　 8 件</p>';
      el.append(frame);
    }""")
    shot(page, folder, "01-browser")
    resize(page, "web", pane, -134)
    page.wait_for_function(PLACED + " && operations.includes('hide')")
    page.mouse.move(200, 790)
    shot(page, folder, "02-wider")
    resize(page, "web", pane, 218)
    page.wait_for_function(PLACED)
    assert page.evaluate("operations.filter(x=>x==='open').length===1 && !operations.includes('close')")
    initial = width(pane)
    for stop in ("Escape", "pointercancel", "blur", "lostpointercapture"):
        start(page, "web", -80)
        assert width(pane) == initial + 80
        if stop == "Escape":
            page.keyboard.press("Escape")
        elif stop == "blur":
            page.evaluate("window.dispatchEvent(new Event('blur'))")
        else:
            handle.evaluate("""(el, type) => {
              const pointerId = window.lastPointer;
              if (type==='lostpointercapture') el.releasePointerCapture(pointerId);
              else el.dispatchEvent(new PointerEvent(type,{pointerId}));
            }""", stop)
            page.mouse.move(1070, 320)
        page.mouse.up()
        expect(handle).not_to_have_attribute("data-dragging", "")
        assert width(pane) == initial == saved(page, "web"), stop
    handle.focus()
    handle.press("ArrowLeft")
    assert width(pane) == initial + 16
    handle.press("Shift+ArrowRight")
    assert width(pane) == initial - 48
    handle.press("Home")
    assert width(pane) == int(handle.get_attribute("aria-valuemin"))
    handle.press("End")
    large = width(pane)
    assert large == int(handle.get_attribute("aria-valuemax")) and width(page.locator(".crew-main")) >= 360
    page.set_viewport_size({"width": 1240, "height": 810})
    page.wait_for_function("document.querySelector('.crew-main').offsetWidth >= 360")
    assert width(pane) < large and saved(page, "web") == large
    page.set_viewport_size({"width": 1780, "height": 940})
    expect(handle).to_have_attribute("aria-valuenow", str(large))
    handle.press("Enter")
    assert width(pane) < large and saved(page, "web") is None
    resize(page, "web", pane, -64)
    kept = width(pane)
    page.evaluate("""() => {
        const write=Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
            if (key==='unicrew.settings.v2' && JSON.parse(value).rightPaneWidths?.web) throw Error('fixture');
            return write.call(this, key, value);
        }
    }""")
    handle.press("ArrowLeft")
    expect(page.get_by_text("幅を保存できませんでした" if lang=="ja" else "Could not save the width").first).to_be_visible()
    assert width(pane) == kept == saved(page, "web")
    page.reload()
    page.locator("[data-boss-composer]:visible").first.wait_for()
    open_web(page)
    assert width(pane) == kept
    handle.dblclick()
    assert saved(page, "web") is None and width(pane) < kept
    page.set_viewport_size({"width": 1060, "height": 820})
    expect(pane).to_have_attribute("data-overlay", "true")
    resize(page, "web", pane, 60)
    start(page, "web", -40)
    page.keyboard.press("Escape")
    page.mouse.up()
    expect(handle).to_be_visible()
    page.set_viewport_size({"width": 390, "height": 820})
    expect(handle).to_be_hidden()
    page.wait_for_function("document.querySelector('.unicrew-side').offsetWidth<=390")
    page.set_viewport_size({"width": 1780, "height": 940})
    expect(pane).to_have_attribute("data-overlay", "false")
    expect(handle).to_be_visible()
    assert width(pane) == saved(page, "web")
    print("OK web", lang, "drag, iframe, native hide/place, cancel, keys, bounds, overlay, restore", flush=True)
    page.get_by_role("button", name="ログイン・点検" if lang == "ja" else "Sign in & inspect", exact=True).click()
    preview = page.locator('[data-testid="preview-tabs"]')
    preview.locator("[data-web-visible=true]").wait_for()
    standard = width(preview)
    preview.get_by_role("button", name="幅を広げる" if lang == "ja" else "Widen", exact=True).click()
    assert width(preview) > standard
    resize(page, "preview", preview, 94)
    preview.get_by_role("button", name="標準の幅" if lang == "ja" else "Standard width", exact=True).click()
    assert width(preview) == standard and saved(page, "preview") is None
    page.set_viewport_size({"width": 390, "height": 820})
    expect(bar(page, "preview")).to_be_hidden()
    assert width(preview) <= 390 and width(pane) <= 390
    print("OK preview", lang, "preset, drag, standard, narrow", flush=True)


def files(page, lang, folder):
    pane = page.locator(".unicrew-side")
    page.locator("[data-toggle-side]:visible").first.click()
    resize(page, "side", pane, -170)
    side = width(pane)
    page.locator(".crew-side-tabs").get_by_role("tab", name="変更" if lang == "ja" else "Changes", exact=True).click()
    page.locator('[data-open-change="staged"]:visible').click()
    review = page.locator(".unicrew-review:visible")
    review.locator('[data-review-line="after-3"]').wait_for()
    resize(page, "review", pane, 136)
    kept = width(pane)
    assert kept != side == saved(page, "side")
    shot(page, folder, "03-review")
    review.get_by_role("button", name="大きく表示" if lang == "ja" else "Expand", exact=True).click()
    expect(bar(page, "review")).to_be_hidden()
    expect(page.locator(".crew-main")).to_be_hidden()
    review.get_by_role("button", name="会話と並べる" if lang == "ja" else "Show beside chat", exact=True).click()
    expect(bar(page, "review")).to_have_attribute("aria-valuenow", str(kept))
    assert width(pane) == kept
    page.reload()
    page.locator("[data-toggle-side]:visible").first.click()
    bar(page, "side").wait_for()
    assert width(pane) == side
    page.locator("[data-dock-terminal]:visible").first.click()
    terminal = page.locator('[data-key-region="terminal"]')
    resize(page, "terminal", terminal, -112)
    shot(page, folder, "04-terminal")
    terminal.get_by_role("button", name="会話の下に表示" if lang == "ja" else "Show below chat", exact=True).click()
    expect(bar(page, "terminal")).to_have_count(0)
    print("OK files", lang, "side, review, expand, restore, terminal side/below", flush=True)


def verify(app, lang, check, folder):
    with app.new_context(locale=lang, viewport={"width": 1780, "height": 940}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(fixture(lang) + "\naddEventListener('pointerdown',e=>window.lastPointer=e.pointerId,true)")
        ctx.set_default_timeout(8500)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(type(e).__name__))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        check(page, lang, folder)
        assert not errors, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--screens", type=Path)
    args = parser.parse_args()
    with sync_playwright() as pw:
        app = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for test in (browser, files):
                verify(app, language, test, args.screens if language == "ja" else None)
        app.close()
