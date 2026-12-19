"""接続中の本人の会話だけで短縮。通常の本文や別の作業に混ぜない。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, provider):
    data,_=seed(lang,None)
    projects=json.loads(data["unicrew.projects.v1"])
    first=projects[0]["conversations"][0]
    first["autoLevel"]="ask"
    first["staff"]=[dict(first["staff"][0],provider=provider,id=provider)]
    data["unicrew.projects.v1"]=json.dumps(projects)
    data.pop(RUN+"demo")
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("id:args.req.session_id, text:args.req.text",
        "id:args.req.session_id, text:args.req.text, compact:args.req.compact_context")
    with browser.new_context(locale=lang,viewport={"width":width,"height":850},service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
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
        emit("result",subtype="success",cost_usd=None,usage=None)
        page.wait_for_function("k=>!!localStorage[k] && !JSON.parse(localStorage[k]).busy && JSON.parse(localStorage[k]).log.some(e=>e.text==='QA original response')",arg=key)
        field.fill("/compact")
        expect(option).to_have_attribute("aria-disabled","false")
        page.evaluate("window.rejectChange=true")
        option.click()
        page.wait_for_function("window.dialogs===1")
        expect(field).to_have_value("/compact")
        assert page.evaluate("calls.filter(c=>c.cmd==='agent_send').length===1")
        page.evaluate("window.rejectChange=false")
        field.fill("/compact next draft")
        field.press("Enter")
        if not page.evaluate("window.dialogs===2"):field.press("Control+Enter")
        page.wait_for_function("calls.some(c=>c.compact)")
        page.wait_for_function("k=>JSON.parse(localStorage[k]).busy",arg=key)
        assert page.evaluate("id=>calls.length>0&&calls.filter(c=>c.compact&&c.id===id&&c.text==='').length===1",session)
        emit("assistant_text",text="QA hidden summary [[完了]]")
        if provider=="codex":emit("context_compacted")
        emit("result",subtype="success",cost_usd=None,usage=None)
        page.wait_for_function("k=>!JSON.parse(localStorage[k]).busy",arg=key)
        expect(field).to_have_value("next draft")
        record=page.evaluate("k=>JSON.parse(localStorage[k])",key)
        assert record["staff"][provider]["cliSessionId"]=="short-test"
        text=" ".join(v["text"] for v in record["log"])
        assert "QA original response" in text and "QA hidden summary" not in text
        assert ("短くしました" if lang=="ja" else "was shortened") in text if provider=="codex" else (
            "確認できません" if lang=="ja" else "did not confirm") in text
        assert page.evaluate("sent.filter(c=>c==='agent_send').length===2&&sent.filter(c=>c==='agent_start').length===1")
        assert not errors,errors
        print(lang,width,provider,"OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for agent in ("claude","codex"):
                    verify(browser,language,size,agent)
        browser.close()
