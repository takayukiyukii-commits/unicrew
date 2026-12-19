"""目標の操作が普通の本文や別の仕事にならず、残量と履歴が守られることを確認する。"""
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
    bridge=BRIDGE.replace("DATA",json.dumps(data))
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
        panel=page.locator("[data-local-goal]")
        def command(value):
            field.fill("/goal "+value)
            field.press("Enter")
            if not (panel.count() and panel.locator("[data-goal-apply],[data-goal-clear]").count()):
                field.press("Control+Enter")
        def reply(n,text,count):
            page.wait_for_function("n=>calls.filter(c=>c.cmd==='agent_send').length===n",arg=n)
            session=page.evaluate("calls.filter(c=>c.cmd==='agent_send').at(-1).id")
            def emit(kind,**data):
                page.evaluate("emitAgent",dict(session_id=session,kind=kind,**data))
            emit("cli_session_id",cli_session_id="goal-test")
            emit("assistant_text",text=text)
            emit("result",subtype="success",cost_usd=None,usage=dict(input_tokens=count-5,output_tokens=5))
        def state(status):
            expect(panel).to_have_attribute("data-local-goal",status)
            page.wait_for_function("([k,s])=>JSON.parse(localStorage[k]||'{}').localGoal?.status===s",arg=[key,status])
            return page.evaluate("k=>JSON.parse(localStorage[k])",key)
        command("QA compare 77 and 22")
        expect(panel).to_have_attribute("data-local-goal","review")
        expect(page.locator("[data-goal-objective]")).to_have_value("QA compare 77 and 22")
        page.locator("[data-goal-budget]").select_option("25000")
        assert page.evaluate("sent.length")==0
        apply=page.locator("[data-goal-apply]")
        expect(apply).to_be_enabled()
        apply.click()
        expect(field).to_have_value("")
        state("active")
        reply(1,"QA next, calculate difference\n[[目標続行]]",3100)
        page.wait_for_function("calls.filter(c=>c.cmd==='agent_send').length===2")
        assert page.evaluate("calls.filter(c=>c.cmd==='agent_send').every(c=>c.text.includes('QA compare 77 and 22')&&!c.text.includes('/goal'))")
        page.locator("[data-goal-pause]").click()
        paused=state("paused")
        assert paused["localGoal"]["inputTokens"]==3095 and paused["localGoal"]["checks"]==1
        page.wait_for_function("sent.includes('agent_stop')")
        command("resume")
        expect(apply).to_be_enabled()
        apply.click()
        state("active")
        reply(3,"QA verified 77 - 22 = 55\n[[完了]]",2600)
        complete=state("complete")
        assert complete["usage"]["inputTokens"]==5690 and complete["localGoal"]["checks"]==2
        page.locator("[data-goal-details]").click()
        panel.locator("summary").click()
        expect(panel).to_contain_text("QA verified")
        page.evaluate("window.rejectChange=true")
        page.locator("[data-goal-clear]").click()
        page.wait_for_function("window.dialogs>=2")
        state("complete")
        page.evaluate("window.rejectChange=false")
        page.locator("[data-goal-clear]").click()
        expect(panel).to_have_count(0)
        command("QA budget")
        page.locator("[data-goal-budget]").select_option("10000")
        apply.click()
        reply(4,"QA exceeded\n[[目標続行]]",10001)
        capped=state("budget_limited")
        assert capped["usage"]["budgetStopped"] and any("QA verified" in m["text"] for m in capped["log"])
        assert page.evaluate("calls.filter(c=>c.cmd==='agent_send').length===4") and not errors, errors
        print(lang,width,provider,"goal, continue, pause, resume, check, clear, budget OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for provider in ("codex","claude"):
                    verify(browser,language,size,provider)
        browser.close()
