"""接続先に確認した強さを保存し、再起動後も同じ指定で依頼する。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, provider):
    data, _ = seed(lang, None)
    key = "unicrew.projects.v1"
    projects = json.loads(data[key])
    office = projects[0]["conversations"][0]
    office["autoLevel"] = "ask"
    office["staff"] = [dict(office["staff"][0], provider=provider, id=provider)]
    data[key] = json.dumps(projects)
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("case 'agent_start':", """
        case 'agent_named_models':
          calls.push({cmd});return ['qa/test','qa/next','sk-example/name'];
        case 'acp_model_levels':
          if(!["goose","codex-acp"].includes(args.provider))throw "UNKNOWN_PROVIDER";
          calls.push({cmd,provider:args.provider,model:args.model});return args.model==='qa/test'?['high','fake']:['medium'];
        case 'pi_model_levels': case 'muse_model_levels': case 'antigravity_model_levels':
          calls.push({cmd,model:args.model});return args.model==='qa/test'?['low','high','fake']:['medium'];
        case 'agent_permission_response':calls.push({cmd,...args});return;
        case 'agent_start':window.request=args.req;""")
    with browser.new_context(locale=lang, viewport={"width":width, "height":860}, service_workers="block") as ctx:
        ctx.set_default_timeout(12000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-model-trigger]:visible").first.click()
        menu=page.locator("[data-model-menu][open]")
        assert not page.evaluate("calls.some(x=>x.cmd==='agent_named_models')")
        menu.locator("[data-fetch-models]").click()
        expect(menu.locator('[data-model-discovery="loaded"]')).to_be_visible()
        expect(menu.locator('[data-model-id*="sk-example"]')).to_have_count(0)
        for model in ("qa/test","qa/next","qa/test"):
            menu.locator(f'[data-model-id="{provider}:{model}"]').click()
            expect(menu.locator('[data-effort="high"]')).to_have_count(0)
            if provider=="fx":
                expect(menu.locator("[data-named-levels]")).to_have_count(0)
                continue
            menu.locator("[data-named-levels]").click()
            tier="medium" if model=="qa/next" else "high"
            menu.locator(f'[data-effort="{tier}"]').click()
            expect(menu.locator('[data-effort="fake"]')).to_have_count(0)
        if provider in ("goose","codex-acp"):
            assert page.evaluate("calls.filter(x=>x.cmd==='acp_model_levels').map(x=>x.provider)") == [provider]*3
        assert not page.evaluate("sent.length")
        menu.locator("[data-save-model]").click()
        expect(menu).to_have_count(0)
        page.reload()
        field=page.locator("[data-boss-composer]:visible").first
        field.fill("QA_PUBLIC")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        req=page.evaluate("({model:request.model,effort:request.effort,id:request.session_id})")
        if provider in ("fx","antigravity","codex-acp","goose"):
            assert req["model"]=="uc-acp:qa/test" and req.get("effort")==(None if provider=="fx" else "high"),req
            if provider in ("goose","codex-acp"):
                assert page.evaluate("calls.filter(x=>x.cmd==='acp_model_levels').length")==0
            page.evaluate("emitAgent",dict(kind="permission_request",session_id=req["id"],request_id=provider+".1",
                tool_name="file_mutation",input=dict(path="sample.txt",content="QA_VALUE")))
            card=page.locator('[data-decision="permission"]:visible').first
            expect(card).to_contain_text("QA_VALUE")
            card.locator(".crew-decision-primary").click()
            page.wait_for_function("calls.some(x=>x.cmd==='agent_permission_response')")
            assert page.evaluate("calls.find(x=>x.cmd==='agent_permission_response').decision")=="allow_once"
            assert not errors,errors
            print(provider,lang,width,"ok",flush=True)
            return
        assert req["model"]=="uc-"+provider+":qa/test" and req["effort"]=="high",req
        page.evaluate("emitAgent",dict(kind="permission_request",session_id=req["id"],request_id="qa",
            tool_name="AskUserQuestion",input={"questions":[dict(id="q1",question="QA_CHOOSE",
            isOther=False,options=[dict(label="Day"),dict(label="Night")])]}))
        card=page.locator('[data-decision="question"]:visible').first
        card.locator('[data-option="2"]').click()
        card.locator(".crew-decision-primary").click()
        page.wait_for_function("calls.some(x=>x.cmd==='agent_permission_response')")
        answer=page.evaluate("calls.find(x=>x.cmd==='agent_permission_response').decision")
        assert answer.startswith("answer:") and json.loads(answer[7:])==[dict(selected=[1])]
        assert not errors,errors
        print(provider,lang,width,"ok",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        instance=pw.chromium.launch(headless=True)
        for name in ("codex-acp","goose","fx","pi","muse","antigravity"):
            for language in ("ja","en"):
                for size in (1360,420):
                    verify(instance,language,size,name)
        instance.close()
