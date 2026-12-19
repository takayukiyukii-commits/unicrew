"""画面の測定結果と実際の画素を確認。端末や外部サービスへは接続しない。"""
import json
from verify_workspace_tools import OUT, expect, sync_playwright, verify


def visual(page, use):
    sample = ('<style>html,body{margin:0} section{width:480px;height:370px;background:#da2411}</style>'
              '<section>Layout test</section><script>parent.fixtureScriptRan=true</script>')
    args = dict(html=sample, width=320, height=180)
    use("html_preview", args, False)
    raw = use("html_preview", args)
    assert raw.startswith("UNICREW_IMAGE\n")
    shot = json.loads(raw.split("\n", 1)[1])
    meta = json.loads(shot["text"])
    assert meta["width"] == 320 and meta["height"] == 180
    assert meta["contentHeight"] == 370 and meta["horizontalOverflow"] >= 160, meta
    assert "horizontal overflow" in meta["warnings"] and "vertical overflow" in meta["warnings"]
    assert shot["mime"] == "image/jpeg" and len(shot["data"]) < 160010
    pixel = page.evaluate("""async data => {
        const img=new Image();img.src='data:image/jpeg;base64,'+data;await img.decode();
        const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
        const context=canvas.getContext('2d');context.drawImage(img,0,0);
        return Array.from(context.getImageData(85,85,1,1).data);
    }""", shot["data"])
    assert pixel[0] > 180 and pixel[1] < 70 and pixel[2] < 60, pixel
    assert not page.evaluate("!!window.fixtureScriptRan")
    assert not page.locator('iframe[sandbox="allow-same-origin"]').count()
    use("html_preview", {"file": "../private.html"}, False, False)
    use("html_preview", {"file": "C:/data/file.html"}, False, False)
    use("html_preview", {"file": "preview.html"}, False)
    use("html_preview", {"file": "preview.html"}, False, pages=2)
    assert "UNICREW_IMAGE" in use("html_preview", {"file": "preview.html"}, pages=2)
    use("html_render", dict(file="preview.html", title="Reviewed sample"), pages=2)
    expect(page.locator('[data-published="html"] iframe[title$="Reviewed sample"]')).to_be_visible()
    expect(page.frame_locator('[data-published="html"] iframe[title$="Reviewed sample"]').get_by_text("Preview from disk")).to_be_visible()
    assert not page.evaluate("!!window.fixtureScriptRan")


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                verify(browser, lang, width, visual, """
                  case "review_content": if(args.file!=="preview.html")throw Error("unexpected");
                    return {modified:'<p>Preview from disk</p>', original:'',binary:false,too_large:false};
                """, isolated_frame=True)
        browser.close()
