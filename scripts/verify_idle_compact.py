"""期限前の自動短縮、見送り、画面復帰と試験時計による期限切れを日英で確認。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, case):
    provider="claude"
    data,_=seed(lang,None)
    projects=json.loads(data["unicrew.projects.v1"])
    first=projects[0]["conversations"][0]
    first["autoLevel"]="ask"
    first["staff"]=[dict(first["staff"][0],provider=provider,id=provider)]
    data["unicrew.projects.v1"]=json.dumps(projects)
    data.pop(RUN+"demo")
    if case!="off":
        data["unicrew.settings.v2"]=json.dumps(dict(authMode="subscription",idleCompaction="onReturn" if case=="return" else "beforeCacheExpires"))
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("id:args.req.session_id, text:args.req.text",
        "id:args.req.session_id, text:args.req.text, compact:args.req.compact_context")
    with browser.new_context(locale=lang,viewport={"width":width,"height":850},service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.clock.install()
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        key=RUN+"demo"
        option=page.locator('[role=option]').filter(has_text="/compact").first
        field.fill("/compact")
        expect(option).to_have_attribute("aria-disabled","true")
        field.fill("QA original message")
        field.press("Enter")
        if field.input_value():field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        session=page.evaluate("calls.find(c=>c.cmd==='agent_send').id")
        def emit(kind,**data):
            page.evaluate("emitAgent",dict(session_id=session,kind=kind,**data))
        emit("cli_session_id",cli_session_id="short-test")
        emit("assistant_text",text="QA original response")
        emit("usage_delta",input_tokens=200005,output_tokens=8,cache_ttl_minutes=5)
        emit("result",subtype="success",cost_usd=None,usage=None)
        page.wait_for_function("k=>!!localStorage[k] && JSON.parse(localStorage[k])?.staff?.claude?.context?.tokens===200005", arg=key)
        note=page.locator("[data-idle-compact]")
        expect(note).to_have_count(0)
        if case=="return":
            page.evaluate("()=>{dispatchEvent(new Event('blur')); dispatchEvent(new Event('focus'))}")
            expect(note).to_be_visible()
            assert not page.evaluate("calls.some(c=>c.compact)")
            note.locator("[data-compact-now]").click()
        else:
            page.clock.fast_forward(184000)
            if case=="off":
                page.clock.fast_forward(25000)
                expect(note).to_have_count(0)
            else:
                expect(note).to_be_visible()
                if case=="skip":
                    note.locator("button").first.click()
                elif case=="draft":
                    field.fill("QA do not shorten")
                elif case=="expired":
                    page.clock.fast_forward(300000)
                elif case=="disabled":
                    page.evaluate("localStorage['unicrew.settings.v2']=JSON.stringify({authMode:'subscription'})")
                page.clock.fast_forward(21000)
        if case in ("auto","return"):
            page.wait_for_function("calls.some(c=>c.compact)")
            page.wait_for_function("k=>JSON.parse(localStorage[k]).busy",arg=key)
            emit("context_compacted")
            emit("result",subtype="success",cost_usd=None,usage=None)
            page.wait_for_function("k=>JSON.parse(localStorage[k]).busy===false",arg=key)
            page.clock.fast_forward(180000)
            assert page.evaluate("calls.filter(c=>c.compact).length")==1
        else:
            page.wait_for_timeout(350)
            assert not page.evaluate("calls.some(c=>c.compact)")
        if case=="draft":
            expect(field).to_have_value("QA do not shorten")
        assert page.evaluate("k=>JSON.parse(localStorage[k]).log.some(e=>e.text==='QA original response')",arg=key)
        assert not errors,errors
        print(lang,width,case,"OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for lang,width in [("ja",1360),("en",420)]:
            for case in ("auto","return","skip","off","expired","draft","disabled"):
                verify(browser,lang,width,case)
        browser.close()
