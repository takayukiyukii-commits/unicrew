"""拒否と代替指示を同じ接続へ届ける。途中の文や秘密の疑いのある値は送らない。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, provider):
    data, _=seed(lang,None)
    key="unicrew.projects.v1"
    projects=json.loads(data[key])
    first=projects[0]["conversations"][0]
    first["autoLevel"]="ask"
    first["staff"]=[dict(first["staff"][0],provider=provider,id=provider)]
    data[key]=json.dumps(projects)
    data.pop(RUN+"demo",None)
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("case 'agent_start':","""case 'agent_permission_response':
        calls.push({cmd,...args});return;
        case 'agent_start':""")
    bridge=bridge.replace("window.sent.push(cmd);","""if(cmd==='agent_send' && args.req.steer_turn){
            window.changes=(window.changes||[]).concat(args.req);return;
        }
        window.sent.push(cmd);""")
    with browser.new_context(locale=lang,viewport={"width":width,"height":860},service_workers="block") as ctx:
        ctx.set_default_timeout(10000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        field.fill("QA")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        session=page.evaluate("calls.find(x=>x.cmd==='agent_send').id")
        if provider=="codex":
            page.evaluate("emitAgent",dict(kind="steer_ready",session_id=session,turn="running"))
        page.evaluate("emitAgent",dict(kind="permission_request",session_id=session,request_id=provider+".1",
                      tool_name="Bash",input={"command":"echo QA_REFUSE"}))
        card=page.locator('[data-decision="permission"]')
        expect(card).to_contain_text("QA_REFUSE")
        card.get_by_role("button",name="代わりの指示を書く" if lang=="ja" else "Suggest another action").click()
        field=card.locator("[data-decline-note]")
        expect(card.get_by_role("button",name="許可する" if lang=="ja" else "Allow",exact=True)).to_have_count(0)
        send=card.get_by_role("button",name="断って指示を送る" if lang=="ja" else "Decline and send")
        field.fill("API_KEY=stub")
        expect(send).to_be_disabled()
        field.fill("QA\u200bCTRL")
        expect(send).to_be_disabled()
        field.fill("QA_READ_ONLY")
        field.press("Enter")
        expect(card).to_be_visible()
        assert not page.evaluate("calls.some(x=>x.cmd==='agent_permission_response')")
        expect(send).to_be_enabled()
        page.wait_for_timeout(1100)
        send.click()
        expect(card).to_have_count(0)
        page.wait_for_function("calls.some(x=>x.cmd==='agent_permission_response')")
        reports=page.evaluate("calls.filter(x=>x.cmd==='agent_permission_response')")
        assert len(reports)==1 and reports[0]["sessionId"]==session and reports[0]["requestId"]==provider+".1"
        if provider=="claude":
            assert reports[0]["decision"]=="deny_with_note:QA_READ_ONLY"
            assert not page.evaluate("window.changes")
        else:
            assert reports[0]["decision"]=="deny"
            page.wait_for_function("window.changes?.length===1")
            assert page.evaluate("changes")==[dict(session_id=session,steer_turn="running",text="【利用者から】\nQA_READ_ONLY")]
        assert page.evaluate("sent.filter(c=>c==='agent_send').length")==1
        assert "API_KEY=stub" not in page.evaluate("JSON.stringify([calls,localStorage])")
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
