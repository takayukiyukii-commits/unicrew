"""同じPCのMCPの確認画面を日英・広い画面と狭い画面で通す。端末とAIには接続しない。"""
import json

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

HOST = """
  let outside;
  window.reviewLog=[];
  window.shareId=0;
  window.outsideCall=(action,args,other={})=>{
    const id='op'+(++window.req);
    outside({payload:{kind:'conversation_tool',request_id:id,session_id:String(window.shareId),action,arguments:args,
      expires_at:Date.now()+90000,...other}});
    return id;
  };
  window.req=0;
"""
ACTIONS = """
  case 'outside_mcp_start':
    return {id:String(++window.shareId), manifest:{mcpServers:{unicrew:{command:'fixture-only',args:['--unicrew-mcp']}}}};
  case 'outside_mcp_review':
    window.reviewLog.push(args.review);
    if(args.review.action==='confirm'&&args.review.code!=='000381')throw new Error('fixture-code');
    if(args.review.action==='claim'&&window.dropWhileApproving)
      outside({payload:{kind:'closed',session_id:args.id}});
    return;
"""


def verify(browser, lang, width):
    errors = []
    data, run = seed(lang, None)
    run["log"][0]["instruction"] = True
    run["log"].extend([dict(id="s", kind="boss", instruction=True, staffId=None,
                           text="password: QA_MUST_HIDE", at=3),
                       dict(id="l", kind="lead", staffId="claude", text="QA_PUBLIC", at=4),
                       dict(id="f", kind="lead", staffId="claude", text="QA_INCOMPLETE", stopped=True, at=5)])
    data[RUN + "demo"] = json.dumps(run)
    bridge = BRIDGE.replace("window.sent = [];", "window.sent = [];" + HOST).replace(
        "switch (cmd) {", "switch(cmd) {" + ACTIONS).replace(
        "if (args.event === 'agent:event')",
        "if(args.event==='outside-mcp://request')outside=callbacks.get(args.handler);if (args.event === 'agent:event')")
    with browser.new_context(locale=lang, viewport={"width": width, "height": 790}, service_workers="block") as ctx:
        ctx.set_default_timeout(10000)
        ctx.route("**/*", route)
        ctx.add_init_script(bridge.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        expect(page.locator("[data-boss-composer]").first).to_be_visible()
        assert page.evaluate("window.shareId===0")
        page.keyboard.press("Control+Shift+p")
        palette = page.locator("[data-command-palette] input")
        palette.fill("このPCのアプリとつなぐ" if lang == "ja" else "Connect an app on this PC")
        palette.press("Enter")
        panel = page.locator("[data-outside-dialog]")
        expect(panel).to_be_visible()

        def button(name):
            return page.locator("[data-outside-"+name+"]")

        def connect(mode):
            button(mode).click()
            manifest = json.loads(button("manifest").input_value())
            assert manifest["mcpServers"]["unicrew"]["args"] == ["--unicrew-mcp"]
            button("code").fill("000381")
            button("confirm").click()
            expect(button("live")).to_be_visible()

        def request(action, args):
            return page.evaluate("([a,b])=>window.outsideCall(a,b)", [action, args])

        def response(task, ok):
            page.wait_for_function("(id)=>window.reviewLog.some(r=>r.action==='reply'&&r.request===id)", arg=task)
            row = page.evaluate("(id)=>window.reviewLog.find(r=>r.action==='reply'&&r.request===id)", task)
            assert row["ok"] is ok
            assert not row["text"] or ok
            return row["text"]

        thread = {"threadId": "current"}
        connect("read")
        response(request("thread_send", dict(thread, text="QA_REJECT")), False)
        button("close").click()
        task = request("thread_read", thread)
        expect(button("active")).to_be_visible()
        expect(panel).not_to_be_visible()
        button("active").click()
        output = button("output").inner_text()
        assert "QA_PUBLIC" in output and "Old question" in output
        assert not any(v in output for v in ["QA_MUST_HIDE", "QA_INCOMPLETE", "D:/fixture"])
        assert panel.evaluate("(el)=>el.scrollWidth<=el.clientWidth+1")
        button("allow").click()
        assert response(task, True) == output
        task = request("thread_configure", thread)
        expect(button("output")).to_contain_text("claude")
        button("deny").click()
        response(task, False)
        button("stop").click()
        connect("control")
        response(request("thread_send", dict(thread, text="/compact")), False)
        task = request("thread_send", dict(thread, text="QA_CANCELLED"))
        expect(button("input")).to_have_text("QA_CANCELLED")
        page.evaluate("window.dropWhileApproving=true")
        button("allow").click()
        expect(page.locator("[data-outside-note=unknown]")).to_be_visible()
        assert not page.evaluate("window.sent")
        page.evaluate("window.dropWhileApproving=false")
        connect("control")
        task = request("thread_send", dict(thread, text="QA_SEND_ONCE"))
        expect(button("input")).to_have_text("QA_SEND_ONCE")
        button("allow").click()
        assert json.loads(response(task, True)) == {"accepted": True}
        page.wait_for_function("window.calls.some(c=>c.cmd==='agent_send')")
        assert page.evaluate("window.calls.filter(c=>c.cmd==='agent_send'&&c.text.includes('QA_SEND_ONCE')).length===1")
        assert not page.evaluate("JSON.stringify(window.calls).includes('QA_CANCELLED')")
        page.evaluate("localStorage.setItem('unicrew.settings.v2',JSON.stringify({authMode:'subscription',workspaceTools:true}))")
        expect(page.locator("[data-outside-note=ended]")).to_be_visible()
        assert not errors, errors
        print(lang, width, "review, refusal, disconnect, once and settings change OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for viewport in (1360, 420):
                verify(browser, language, viewport)
        browser.close()
