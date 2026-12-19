"""専用タブの許可と画面操作を配布版で確認。通常のタブ、外部サイト、実アカウントは使わない。"""
from pathlib import Path
import json
from verify_workspace_tools import OUT, sync_playwright, verify

COMMANDS = """
        case "browser_available": return true;
        case "plugin:event|listen":
          if (args.event==="web-view://change") (window.pageHandlers??=[]).push(args.handler);
          if (args.event==="agent:event") handlers.add(args.handler);
          return args.handler;
        case "browser_surface": {
          window.slots ??= {};
          window.operations ??= [];
          const {id,request:r}=args;
          if (!id.startsWith("ucp-")) throw Error("ordinary");
          window.operations.push(r.action);
          if (r.action==="open") {
            if (r.profile!=="private") throw Error("profile");
            slots[id]={url:r.url,back:false,forward:false};
            setTimeout(()=>window.pageHandlers?.forEach(h=>callbacks.get(h)?.({payload:{id,state:"ready"}})),10);
          }
          if (r.action==="close") {delete slots[id];return {};}
          const slot=slots[id];
          if (!slot) throw Error("stale");
          if (r.action==="navigate") {slot.url=r.url;slot.back=true;}
          if (r.action==="place") window.testDisplay=r.display;
          if (r.action==="hide") slot.hidden=true;
          if (r.action==="place") slot.hidden=false;
          return {...slot};
        }
        case "inspect_page": {
          const {id,request:r,url}=args;
          if (slots[id]?.url!==url) throw Error("stale");
          if (r.action==="snapshot") return {ok:true,title:"Preview",text:"Reviewed",controls:[{selector:"#test"}]};
          if (r.action==="dialog") return {dialog:{message:"Continue?",ticket:"37",kind:"confirm"}};
          if (r.action==="answer") return {answered:r.ticket==="37"};
          if (r.action==="act" && !r.expected) {
            if (r.value!==undefined) throw Error("unapproved input");
            return {ok:true,target:{label:"Apply"},expected:"one"};
          }
          if (r.action==="act" && r.expected==="one") {window.didClick=true;return {ok:true,done:true};}
          if (r.action==="evaluate") return {ok:true,value:"Preview"};
          if (r.action==="wait") return {ok:true,ready:r.selector==="#test"};
          throw Error("unknown");
        }
        case "record_page": {
          const {id,request:r}=args;
          if (r.action==="stop") return;
          if (!slots[id] || r.keys) throw Error("wrong recording");
          if (r.action==="start") return;
          if (slots[id].hidden) throw "RECORD_PAUSED";
          const frame=document.createElement("canvas");frame.width=640;frame.height=360;
          const ctx=frame.getContext("2d");ctx.fillStyle="#124426";ctx.fillRect(0,0,640,360);
          const blob=await new Promise(done=>frame.toBlob(done,"image/jpeg"));
          return blob.arrayBuffer();
        }
"""


def review(page, use):
    url = "https://page.test/start"
    assert json.loads(use("preview_status", {}))["tabs"] == []
    use("preview_open", {"url": "file:///test"}, False, False)
    use("preview_open", {"url": url}, False)
    assert not page.evaluate("window.operations?.includes('open')")
    opened = json.loads(use("preview_open", {"url": url}))
    key = {"tab": opened["tab"]}
    assert opened["opened"]
    page.locator('[data-testid="preview-tabs"] [data-web-visible=true]').wait_for()
    # 高倍率でも下の角までページが見え、別の画面が前に出た場合と区別できる。
    assert page.locator('[data-testid="preview-tabs"] [data-web-area]').evaluate("""area => {
        const r = area.getBoundingClientRect();
        return [r.left+3, r.right-3].every(x => [r.top+3, r.bottom-3].every(y =>
            area.contains(document.elementFromPoint(x, y))));
    }""")
    assert json.loads(use("preview_status", key))["tabs"][0]["url"] == url
    use("preview_navigate", dict(key, mode="go", url="https://other.test/"), False, False)
    use("preview_navigate", dict(key, mode="go", url="https://page.test/next"))
    use("preview_navigate", dict(key, mode="reload"))
    use("preview_resize", dict(key, width=390))
    use("preview_set_appearance", dict(key, theme="dark"))
    page.wait_for_function("testDisplay?.theme==='dark' && testDisplay?.pageWidth===Math.round(390 * devicePixelRatio)")
    use("preview_resize", dict(key, fit=True))
    use("preview_snapshot", key, False, pages=2)
    reply = use("preview_snapshot", dict(key, image=True), pages=2)
    image = json.loads(reply.split("\n", 1)[1])
    assert image["data"].startswith("/9j/") and "Reviewed" in image["text"]
    button = dict(key, op="click", selector="#test")
    use("preview_act", button, False)
    use("preview_act", dict(key, op="fill", selector="#q", value="sample"), False)
    assert not page.evaluate("window.didClick")
    use("preview_act", button)
    assert page.evaluate("didClick")
    use("preview_evaluate", dict(key, expression="document.title"), pages=2)
    assert json.loads(use("preview_wait_for", dict(key, selector="#test")))["ready"]
    info = json.loads(use("preview_dialog", key, pages=2))
    use("preview_dialog", dict(key, ticket="36", accept=True), False, False)
    use("preview_dialog", dict(key, ticket=info["dialog"]["ticket"], accept=False))
    use("preview_recording_start", dict(key, clicks=True))
    use("preview_act", button)
    # ダイアログを即座に閉じても、録画の時計が進んだ後で停止する。録画データ自体も必須。
    page.wait_for_function(r"""Array.from(document.querySelectorAll('[data-testid="preview-tabs"] button'))
        .some(button=>/^(?:Stop recording|録画を停止)\s+[1-9]\d*s$/.test(button.innerText.trim()))""")
    clip = json.loads(use("preview_recording_stop", key))
    assert clip["stopped"] and clip["localReview"] and clip["seconds"] >= 1 and clip["bytes"] > 0
    second = json.loads(use("preview_open", {"url": "https://page.test/second"}))
    assert len(json.loads(use("preview_list", {}))["tabs"]) == 2
    assert len(page.evaluate("Object.keys(slots)")) == 2
    use("preview_close", {"tab": second["tab"]})
    use("preview_close", key, False)
    use("preview_close", key)
    use("preview_close", key, False, False)
    page.wait_for_function("Object.keys(slots).length===0")
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")


def isolated(browser):
    source = (Path(__file__).resolve().parents[1] / "src-tauri/src/browser_assist.js").read_text(encoding="utf-8")
    with browser.new_context() as ctx:
        page = ctx.new_page()
        page.set_content("""<!doctype html><title>Visible only</title><h1 id=heading>Example</h1>
            <p hidden>DO_NOT_SHARE</p><label>Query <input id=q value="DO_NOT_SHARE"></label>
            <button id=go onclick="this.textContent='Done'">Apply</button>
            <select id=items><option>A</option><option>B</option></select>
            <input type=checkbox id=box><textarea id=body>DO_NOT_SHARE</textarea>""")
        def perform(action, **kw):
            return page.evaluate(source, [page.url, {"action": action, **kw}])

        result = perform("snapshot")
        assert result["ok"] and len(result["controls"]) == 5 and "DO_NOT_SHARE" not in json.dumps(result)
        for expression in ("document.title", "document.querySelector('#heading').getBoundingClientRect()",
                           "document.querySelectorAll('input').length", "document.body.innerText"):
            value = perform("evaluate", expression=expression)
            assert value["ok"] and "DO_NOT_SHARE" not in json.dumps(value)
        for expression in ("document.body.innerHTML", "document.querySelector('#q').value", "window.open()"):
            assert not perform("evaluate", expression=expression)["ok"]
        assert perform("wait", selector="#heading", text="Example")["ready"]
        assert not perform("wait", text="DO_NOT_SHARE")["ready"]
        for op, target, value in (("fill", "#q", "hi"), ("select", "#items", "B"), ("check", "#box", None),
                                  ("hover", "#go", None), ("scroll", "#heading", None), ("click", "#go", None)):
            args = dict(op=op, selector=target, value=value)
            review = perform("act", op=op, selector=target)
            assert review["ok"] and not perform("act", expected="different", **args)["ok"]
            assert perform("act", expected=review["expected"], **args)["done"]
        assert page.locator("#q").input_value() == "hi" and page.locator("#items").input_value() == "B"
        assert page.locator("#go").inner_text() == "Done" and page.locator("#box").is_checked()
        page.set_content("<input type=password><button>Test</button>")
        assert not perform("snapshot")["ok"]
        assert not perform("act", op="click", selector="button")["ok"]
    print("isolated DOM OK", flush=True)


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        isolated(browser)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                verify(browser, lang, width, review, COMMANDS, settings={"browserTools": True},
                       device_scale=1.5 if width == 1360 else 1.25)
        browser.close()
