"""次の一言は本人が選ぶまで下書きにも履歴にも混ぜず、利用量を別に扱う。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

DRAFT="QA: 次の色を提案してください"
def verify(browser,lang,width,provider):
    data,_=seed(lang,None)
    projects=json.loads(data["unicrew.projects.v1"])
    chat=projects[0]["conversations"][0]
    chat["autoLevel"]="ask"
    chat["staff"]=[dict(chat["staff"][0],provider=provider,id="lead")]
    data["unicrew.projects.v1"]=json.dumps(projects)
    data.pop(RUN+"demo")
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace(
        "window.sent.push(cmd);",
        """if(cmd==="agent_start")window.wantsSuggestion=args.req.prompt_suggestions===true;
        window.sent.push(cmd);""")
    with browser.new_context(locale=lang,viewport={"width":width,"height":830},service_workers="block") as ctx:
        ctx.set_default_timeout(10000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda err:errors.append(str(err)))
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        field.wait_for()
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile=page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("conversation")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "会話の進め方" if lang=="ja" else "Conversation flow",exact=True).first.click()
        pref=page.get_by_test_id("setting-promptSuggestions")
        expect(pref).not_to_be_checked()
        pref.check()
        page.wait_for_function("JSON.parse(localStorage['unicrew.settings.v2']).promptSuggestions===true")
        page.keyboard.press("Escape")
        page.reload()
        offer=page.locator("[data-follow-suggestion]")
        def answer(n):
            field.fill("QA request "+str(n))
            field.press("Enter")
            if field.input_value():
                field.press("Control+Enter")
            page.wait_for_function("n=>sent.filter(c=>c==='agent_send').length===n",arg=n)
            sid=page.evaluate("calls.filter(c=>c.cmd==='agent_send').at(-1).id")
            assert page.evaluate("window.wantsSuggestion")
            def emit(kind,**args):
                page.evaluate("emitAgent",dict(session_id=sid,kind=kind,**args))
            turn="qa-"+str(n) if provider=="codex" else None
            if turn:
                emit("steer_ready",turn=turn)
            emit("prompt_suggestion",turn=turn,text="too early",usage=None)
            expect(offer).to_have_count(0)
            emit("assistant_text",text="QA response "+str(n))
            emit("result",subtype="success",usage={"input_tokens":100,"output_tokens":5})
            page.wait_for_function("k=>JSON.parse(localStorage[k]||'{}').busy===false",arg=RUN+"demo")
            emit("prompt_suggestion",turn="older",text="incorrect",usage=None)
            expect(offer).to_have_count(0)
            emit("prompt_suggestion",turn=turn,text=DRAFT,
                 usage={"input_tokens":16169,"cached_input_tokens":16114,"output_tokens":7} if turn else None)
            expect(offer).to_contain_text(DRAFT)
            expect(field).to_have_value("")
            assert offer.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
            assert page.evaluate("s=>!JSON.stringify(localStorage).includes(s)",DRAFT)
        answer(1)
        offer.locator("button").last.click()
        expect(offer).to_have_count(0)
        answer(2)
        field.fill("keep me")
        expect(offer).to_have_count(0)
        expect(field).to_have_value("keep me")
        field.fill("")
        offer.locator("button").first.click()
        expect(field).to_have_value(DRAFT)
        expect(offer).to_have_count(0)
        assert page.evaluate("sent.filter(c=>c==='agent_send').length===2")
        field.fill("")
        answer(3)
        page.wait_for_function("([k,n])=>JSON.parse(localStorage[k]).history?.length===n",
                               arg=[RUN+"demo",6 if provider=="codex" else 3])
        saved=page.evaluate("k=>JSON.parse(localStorage[k])",RUN+"demo")
        assert DRAFT not in json.dumps(saved,ensure_ascii=False)
        assert saved["usage"]["inputTokens"]==3*(100+(16169 if provider=="codex" else 0))
        page.reload()
        field.wait_for()
        expect(offer).to_have_count(0)
        assert not errors and not page.evaluate("sent.length"),errors
        print(lang,width,provider,"off, accept, dismiss, stale, usage, no storage OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for name in ("codex","claude"):
                    verify(browser,language,size,name)
        browser.close()
