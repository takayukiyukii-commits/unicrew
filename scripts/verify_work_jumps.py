"""OSのクリックだけを模擬し、配布画面の会話・確認・端末へ正しく戻ることを検査する。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright
from verify_terminal_history import TERMINALS, CASES

SETUP = TERMINALS + """
  window.notices=[]; window.answers=[];
  const attention = new Set();
  window.jump = ([i,action])=> {
    for (const id of attention) callbacks.get(id)?.({payload:{tag:notices[i].tag, action}});
  };
  window.titleText = ([id,title])=>{
    const text=String.fromCharCode(27)+']0;'+title+String.fromCharCode(7);
    for (const fn of sinks.values()) fn({payload:{id, data:btoa(String.fromCharCode(...new TextEncoder().encode(text)))}});
  };
"""
EXTRA = CASES + """
        case "notify_with_actions": notices.push(args); return;
        case "agent_permission_response": answers.push(args); return;
"""


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    for key in ("unicrew.projects.v1","unicrew.offices.v1"):
        data[key] = data[key].replace('"tagline": ""', '"autoLevel": "ask", "tagline": ""')
    data["unicrew.terminal.layout.v1"] = json.dumps(dict(pages=[dict(id="page-main",panes=[
        dict(kind="claude",cliId="claude",key="pane-first",cwd="D:/fixture")])]))
    bridge = BRIDGE.replace("DATA",json.dumps(data)).replace("window.sent = [];", "window.sent=[];" + SETUP)
    bridge = bridge.replace("switch (cmd) {", "switch (cmd) {" + EXTRA).replace("return args.handler;", """
          if (args.event==='attention:action') attention.add(args.handler);
          if (args.event==='pty://data') sinks.set(args.handler,callbacks.get(args.handler));
          return args.handler;""")
    with browser.new_context(locale=lang,viewport={"width":width,"height":890},service_workers="block") as ctx:
        ctx.set_default_timeout(11000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        field.wait_for()
        page.keyboard.press("Control+j")
        pane=page.locator("[data-pane-key]:visible").first
        pane.wait_for()
        pane_id=pane.get_attribute("data-pane-key")
        page.wait_for_function("shells.length>0")
        first=page.evaluate("shells.at(-1).id")
        page.evaluate("titleText",[first,"◐ task"])
        page.locator('[data-key-region="terminal"]').get_by_role("button",name="ターミナルを隠す" if lang=="ja" else "Hide terminal",exact=True).click()
        field.fill("Review the fixture")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("calls.some(c=>c.cmd==='agent_send')")
        session=page.evaluate("calls.find(c=>c.cmd==='agent_send').id")

        def active(key):
            page.wait_for_function("v=>JSON.parse(localStorage['unicrew.projects.active.v1'])===v",arg=key)

        def second():
            if not page.locator(".crew-project:visible").count():
                page.keyboard.press("Control+b")
            row=page.locator(".crew-list-item:visible").filter(has=page.get_by_text("Second",exact=True)).first
            row.locator(".crew-project").click()
            active("other")

        second()
        page.evaluate("emitAgent",dict(kind="permission_request", session_id=session,
                                        request_id="request-one", tool_name="Read", input={"file_path":"qa.md"}))
        page.wait_for_function("notices.length===1")
        page.evaluate("jump",[0,""])
        active("demo")
        assert page.evaluate("!answers.length && calls.filter(c=>c.cmd==='agent_send').length===1")
        assert page.evaluate("!calls.some(c=>c.cmd==='agent_stop')")
        second()
        page.get_by_role("button",name="会話を開く" if lang=="ja" else "Open conversation",exact=True).last.click()
        active("demo")
        assert not page.evaluate("answers.length")
        page.wait_for_timeout(3350)
        page.evaluate("titleText",[first,"✳ done"])
        page.wait_for_function("notices.length>=2")
        before=page.evaluate("[shells.length,writes.length]")
        page.evaluate("jump",[1,"open"])
        expect(page.locator(f"[data-pane-key='{pane_id}']")).to_be_visible()
        page.wait_for_function("key=>document.activeElement?.dataset.paneKey===key",arg=pane_id)
        assert before==page.evaluate("[shells.length,writes.length]")
        page.evaluate("jump",[0,"open"])
        field.wait_for()
        active("demo")
        assert page.evaluate("!answers.length && calls.filter(c=>c.cmd==='agent_send').length===1")
        assert not errors, errors
        print(lang,width,"OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as p:
        browser=p.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
