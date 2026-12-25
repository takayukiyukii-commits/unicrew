"""配布用の画面で配色を探す。配布先は作り物に置き換え、外には通信しない。"""
from hashlib import sha256
from io import BytesIO
from PIL import Image
import json
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile, ZIP_DEFLATED
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright


def files():
    info = dict(name="qa", namespace="Colors", displayName="Test", version="1.0.0", license="MIT",
                verified=True, downloadCount=91)
    source = "https://open-vsx.org/api/Colors/qa/1.0.0/file/"
    info["files"] = dict(manifest=source+"package.json", download=source+"qa.vsix", sha256=source+"qa.sha256")
    themes = [dict(label=key, uiTheme=side, path="./themes/"+key+".json") for key, side in
              [("Sea", "vs"), ("Forest", "vs"), ("Sky", "vs-dark")]]
    manifest = json.dumps(dict(name="qa", publisher="Colors", version="1.0.0", license="MIT",
                               contributes=dict(themes=themes)))
    buf = BytesIO()
    with ZipFile(buf, "w", ZIP_DEFLATED) as out:
        out.writestr("extension/package.json", manifest)
        for name, color in zip(["Sea", "Forest", "Sky"], ["#efffff", "#e1fae1", "#101112"]):
            out.writestr("extension/themes/"+name+".json",
                         json.dumps({"colors": {"editor.background": color, "focusBorder": "#037"}}))
        out.writestr("extension/ignored.js", "window.noExtension=false;")
    block = buf.getvalue()
    return {"/api/-/search": json.dumps({"extensions": [info, dict(namespace="../", name="unsafe")]}),
            "/api/Colors/qa": json.dumps(info), "/Colors/qa/1.0.0/package.json": manifest,
            "/Colors/qa/1.0.0/qa.vsix": block, "/Colors/qa/1.0.0/qa.sha256": sha256(block).hexdigest()}


def open_settings(page, lang):
    page.keyboard.press("Control+,")
    page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
    mobile = page.locator(".settings-mobile-page:visible")
    if mobile.count():
        mobile.select_option("appearance")
    else:
        page.locator(".settings-page-links:visible").get_by_role("button", name=
            "見た目と読みやすさ" if lang == "ja" else "Appearance & readability", exact=True).first.click()
    page.locator("[data-palette-library] > summary").click()
    page.locator("[data-vsx] > summary").click()


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    data["unicrew.sendAnonymousUsage"] = "0"
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("window.dialogs = (", """
          window.message = args.message;
          window.dialogs = (""")
    content = files()
    errors = []
    requests = []

    def local(r):
        req = r.request
        u = urlsplit(req.url)
        if u.netloc == "unicrew.local.test":
            return route(r)
        expected = "open-vsx.org" if u.path.startswith("/api/") else "openvsx.eclipsecontent.org"
        if u.scheme != "https" or u.netloc != expected or u.path not in content:
            errors.append("unexpected")
            return r.abort()
        assert req.method == "GET" and not req.post_data
        assert all(x not in req.all_headers() for x in ("cookie", "authorization", "referer"))
        if u.path == "/api/-/search":
            assert parse_qs(u.query) == dict(query=["ocean"], category=["Themes"], sortBy=["downloadCount"],
                                            size=["12"], sortOrder=["desc"])
        else:
            assert not u.query
        requests.append(u.path)
        return r.fulfill(headers={"access-control-allow-origin": "*"}, body=content[u.path])

    with browser.new_context(locale=lang, viewport={"width": width, "height": 900}, service_workers="block") as ctx:
        ctx.route("**/*", local)
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        page.set_default_timeout(12000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        open_settings(page, lang)
        mode = page.locator("[data-palette-option=grayscale]")
        swatch = page.locator('[data-color-preset="mint"] [aria-hidden]').first
        def chroma():
            with Image.open(BytesIO(swatch.screenshot(animations="disabled"))) as sample:
                pixels = sample.get_flattened_data() if hasattr(sample, "get_flattened_data") else sample.getdata()
                return max(max(px[:3])-min(px[:3]) for px in pixels)
        expect(mode).not_to_be_checked()
        assert chroma() > 20
        mode.check()
        page.wait_for_function("document.documentElement.dataset.grayscale==='true'")
        assert chroma() <= 2
        mode.uncheck()
        page.wait_for_function("document.documentElement.dataset.grayscale==='false'")
        assert chroma() > 20
        box = page.locator("[data-vsx]")
        search = box.locator("[data-vsx-search]")
        word = box.locator("[data-vsx-word]")
        word.fill("https://test.invalid/")
        search.click()
        expect(box.get_by_role("alert")).to_be_visible()
        page.evaluate("window.noExtension=true;window.rejectChange=true")
        word.fill("ocean")
        search.click()
        page.wait_for_function("window.dialogs===1")
        assert not requests and page.evaluate("message.includes('ocean')&&message.includes('open-vsx.org')")
        page.evaluate("window.rejectChange=false")
        word.press("Enter")
        read = box.locator("[data-vsx-read]")
        expect(read).to_have_count(1)
        assert len(requests) == 2
        page.evaluate("window.rejectChange=true")
        read.click()
        page.wait_for_function("window.dialogs===3")
        expect(read).to_be_enabled()
        assert len(requests) == 2 and page.evaluate("message.includes('Colors.qa')&&message.includes('MIT')")
        page.evaluate("window.rejectChange=false")
        digest = "/Colors/qa/1.0.0/qa.sha256"
        old = content[digest]
        content[digest] = "a"*64
        read.click()
        expect(box.get_by_role("alert")).to_be_visible()
        expect(box.locator("[data-vsx-ready]")).to_have_count(0)
        content[digest] = old
        read.click()
        box.locator("[data-vsx-side=light]").select_option(label="Forest")
        box.locator("[data-vsx-choose]").click()
        edit = page.locator("[data-edit-palette]")
        expect(edit.locator("input").first).to_have_value("Forest")
        expect(edit.locator("[data-variant=light] [data-swatch=canvas]")).to_have_value("#e1fae1")
        expect(edit.locator("[data-variant=dark] [data-swatch=canvas]")).to_have_value("#101112")
        assert not page.evaluate("JSON.parse(localStorage['unicrew.settings.v2']||'{}').colorThemes")
        edit.locator("[data-css-editor] summary").click()
        source = edit.locator("[data-css-source]")
        old_css = source.input_value()
        source.fill("html { display:none }")
        expect(edit.locator("[data-css-apply]")).to_be_disabled()
        expect(edit.locator('[type=submit]')).to_be_disabled()
        edit.locator("[data-css-undo]").click()
        expect(source).to_have_value(old_css)
        source.fill(old_css.replace("#e1fae1;", "#eeeeee; --color-text:#223344; --color-border:#aabbcc;"))
        edit.locator("[data-css-apply]").click()
        expect(edit.locator("[data-variant=light] [data-swatch=canvas]")).to_have_value("#eeeeee")
        edit.locator('[type=submit]').click()
        page.wait_for_function("JSON.parse(localStorage['unicrew.settings.v2']).colorThemes?.[0]?.name==='Forest'")
        saved = page.evaluate("JSON.parse(localStorage['unicrew.settings.v2']).colorThemes[0]")
        assert saved["variants"]["light"]["border"] == "#aabbcc" and "css" not in saved
        page.wait_for_function("document.documentElement.style.getPropertyValue('--color-border')==='#aabbcc'")
        assert page.evaluate("window.noExtension && !sent.includes('agent_send')")
        assert page.evaluate("!localStorage['unicrew.settings.v2'].includes('openvsx')")
        assert len(requests) == 10 and not errors, (len(requests), errors)
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                verify(browser, language, size)
        browser.close()
