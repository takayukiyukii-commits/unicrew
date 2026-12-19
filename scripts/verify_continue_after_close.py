"""手で頼んだ仕事の再読込で、前と同じ条件のときだけ状況確認を一通送る。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, change):
    data, _ = seed(lang, None)
    bridge = BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {","""
      if(cmd==="agent_start") window.lastStart=args.req;
      switch (cmd) {
        case "branch_current": return localStorage.branch || "one";""")
    with browser.new_context(locale=lang,viewport={"width":width,"height":870},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.set_default_timeout(12000)
        ctx.add_init_script(bridge)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        field.fill("Prepare summary QA_ORIGINAL")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("calls.some(c=>c.cmd==='agent_send')")
        first=page.evaluate("calls.find(c=>c.cmd==='agent_send').id")
        key=RUN+"demo"
        page.evaluate("emitAgent",dict(kind="cli_session_id",session_id=first,cli_session_id="qa-local-id"))
        page.wait_for_function("""k=>{
          const r=JSON.parse(localStorage[k]);
          return r.busy && !!r.continuation && r.staff.claude.cliSessionId==='qa-local-id';
        }""",arg=key)
        if change:
            page.evaluate("localStorage.branch='two'")
        page.reload()
        button=page.locator("[data-resume-interrupted]:visible button").first
        button.wait_for()
        assert not page.evaluate("sent.includes('agent_send')")
        field.fill("Keep this draft")
        button.click()
        if change:
            page.wait_for_function("k=>!JSON.parse(localStorage[k]).busy",arg=key)
            assert not page.evaluate("sent.includes('agent_start')||sent.includes('agent_send')")
        else:
            page.wait_for_function("calls.some(c=>c.cmd==='agent_send')")
            last=page.evaluate("lastStart")
            assert last["resume_cli_session_id"]=="qa-local-id" and last["permission_mode"]=="ask"
            message=page.evaluate("calls.find(c=>c.cmd==='agent_send').text")
            assert "QA_ORIGINAL" not in message and ("実行する前に改めて" if lang=="ja" else "Ask me again") in message
            assert page.evaluate("sent.filter(x=>x==='agent_send').length===1")
        expect(field).to_have_value("Keep this draft")
        expect(button).to_have_count(0)
        assert not errors,errors
        print(lang,width,"changed" if change else "continued","OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for changed in (False,True):
                    verify(browser,language,size,changed)
        browser.close()
