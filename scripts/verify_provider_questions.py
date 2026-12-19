"""本人への質問は画面で選んでから回答し、秘密や期限切れの返事を送らない。"""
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
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("case 'agent_start':","""case 'agent_permission_response':
        calls.push({cmd,...args});return;
        case 'agent_start':""")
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
        card=page.locator('[data-decision="question"]:visible').first
        q=dict(id="q1",header="QA",question="QA private question",multiSelect=True,
               options=[dict(label="One",description="Option"),dict(label="Two",preview="Example")])
        q2=dict(id="q2",header="Test",question="QA details",isOther=True,options=[])
        def ask(n,qs):
            page.evaluate("emitAgent",dict(kind="permission_request",session_id=session,
                request_id=f"{provider}.{n}",tool_name="AskUserQuestion",input=dict(questions=qs,**({"acpQuestion":True} if provider=="kimi" else {}))))
        def answer(n):
            page.wait_for_function("n=>calls.filter(x=>x.cmd==='agent_permission_response').length===n",arg=n)
            return page.evaluate("calls.filter(x=>x.cmd==='agent_permission_response').at(-1)")
        if provider=="kimi":
            q=dict(q,isOther=False,multiSelect=False)
            ask(1,[q])
            expect(card).to_contain_text("QA private question")
            expect(card.locator("textarea")).to_have_count(0)
            expect(page.locator('[data-decision="permission"]')).to_have_count(0)
            send=card.locator(".crew-decision-primary")
            expect(send).to_be_disabled()
            card.locator('[data-option="1"]').click()
            card.locator('[data-option="2"]').click()
            expect(card.locator('[data-option="1"]')).to_have_attribute("aria-pressed","false")
            page.wait_for_function("k=>JSON.parse(localStorage[k]).permissions?.length===1",arg=RUN+"demo")
            assert page.evaluate("()=>Object.values(localStorage).every(s=>!s.includes('QA private question'))")
            assert not page.evaluate("calls.some(x=>x.cmd==='agent_permission_response')")
            send.click()
            row=answer(1)
            assert row["decision"].startswith("answer:") and json.loads(row["decision"][7:])==[dict(selected=[1])]
            ask(2,[q])
            card.locator(".crew-decision-secondary").first.click()
            assert answer(2)["decision"]=="deny"
            ask(3,[dict(q,isSecret=True)])
            assert answer(3)["decision"]=="deny"
            expect(card).to_have_count(0)
            assert not errors,errors
            print(lang,width,provider,"OK",flush=True)
            return
        ask(1,[q,q2])
        expect(card).to_contain_text("QA private question")
        expect(page.locator('[data-decision="permission"]')).to_have_count(0)
        send=card.locator(".crew-decision-primary")
        expect(send).to_be_disabled()
        first=card.locator('[data-option="1"]')
        first.click()
        first.press("2")
        expect(first).to_have_attribute("aria-pressed","true" if provider=="claude" else "false")
        expect(card.locator('[data-option="2"]')).to_have_attribute("aria-pressed","true")
        other=card.locator("textarea").last
        other.fill("token=example")
        expect(send).to_be_disabled()
        expect(card.locator("[role=alert]")).to_be_visible()
        other.fill("QA personal answer")
        expect(send).to_be_enabled()
        expect(send).not_to_have_attribute("aria-disabled","true")
        page.wait_for_function("k=>JSON.parse(localStorage[k]).permissions?.length===1",arg=RUN+"demo")
        assert page.evaluate("()=>Object.values(localStorage).every(s=>!s.includes('QA private question')&&!s.includes('QA personal answer'))")
        assert not page.evaluate("calls.some(x=>x.cmd==='agent_permission_response')")
        send.click()
        row=answer(1)
        assert row["sessionId"]==session and row["requestId"]==provider+".1"
        assert row["decision"].startswith("answer:") and json.loads(row["decision"][7:])==[
            dict(selected=[0,1] if provider=="claude" else [1]),dict(selected=[],text="QA personal answer")]
        expect(card).to_have_count(0)
        ask(2,[q])
        card.locator(".crew-decision-secondary").first.click()
        assert answer(2)["decision"]=="deny"
        ask(3,[dict(q,isSecret=True)])
        assert answer(3)["decision"]=="deny"
        expect(card).to_have_count(0)
        form=dict(id="approval_choice",header="MCP · docs",question="Test review",isOther=False,
                  options=[dict(label="Deny"),dict(label="Allow once")])
        page.evaluate("emitAgent",dict(kind="permission_request",session_id=session,request_id=provider+".4",
            tool_name="AskUserQuestion",input=dict(mcpForm=True,questions=[form])))
        expect(card).to_contain_text("MCP · docs")
        expect(card.locator("textarea")).to_have_count(0)
        expect(send).to_be_disabled()
        expect(card.locator("[data-option]")).to_have_count(2)
        card.locator('[data-option="2"]').click()
        send.click()
        assert json.loads(answer(4)["decision"][7:])==[dict(selected=[1])]
        expect(card).to_have_count(0)
        assert not errors,errors
        print(lang,width,provider,"OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for agent in ("claude","codex","kimi"):
                    verify(browser,language,size,agent)
        browser.close()
