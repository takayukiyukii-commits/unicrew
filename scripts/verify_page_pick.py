"""表示されたページで選択面を動かす。リンク先やフォームへの操作は発生させない。"""
from pathlib import Path
from playwright.sync_api import sync_playwright

SOURCE = (Path(__file__).resolve().parents[1] / "src-tauri/src/browser_quote.js").read_text(encoding="utf8")
CONTENT = """<!doctype html><html><body>
<p>最初の行</p><p>選んだ文章<span hidden>見せない</span></p>
<button id="change" onclick="window.clicked++">Change</button>
<a href="https://example.invalid/private?code=DO_NOT_ADD">Go</a>
<form><label>User<input value="FORM_VALUE"></label></form>
<textarea>textarea</textarea><div contenteditable>Editing</div>
</body></html>"""


def exercise(page, w):
    page.set_content(CONTENT)
    page.evaluate("window.clicked=0")
    def probe(op):
        return page.evaluate(SOURCE, [op, "qa-123456"])
    for selector, want in [("p:nth-of-type(2)", "選んだ文章"), ("#change", "Change"), ("a", "Go"),
                           ("input", None), ("textarea", None), ("div[contenteditable]", None)]:
        box = page.locator(selector).bounding_box()
        assert probe("start") == {"status": "waiting"}
        assert probe("read") == {"status": "waiting"}
        page.mouse.click(box["x"] + 4, box["y"] + box["height"]/2)
        data = probe("read")
        if want:
            assert data["text"] == want and data["status"] == "picked", data
            assert page.locator(data["selector"]).count() == 1
            assert not any(s in str(data) for s in ["FORM_VALUE", "DO_NOT_ADD", "見せない"])
        else:
            assert data == {"status":"stopped"}
        assert probe("read") == {"status":"stopped"}
    assert page.evaluate("window.clicked") == 0
    assert probe("start") == {"status":"waiting"}
    page.keyboard.press("Escape")
    assert probe("read") == {"status":"stopped"}
    page.evaluate("getSelection().selectAllChildren(document.querySelector('p'))")
    assert probe("start")["text"] == "最初の行"
    print("選択・除外・取消", w, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for width in (1360, 420):
            with browser.new_page(viewport={"width":width, "height":820}) as tab:
                exercise(tab, width)
        browser.close()
