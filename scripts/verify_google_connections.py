"""公式 CLI の登録・担当の切り替えで、会話や許可を意図せず持ち越さない。"""
import json
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright

MOCK="""
      window.entries ??= [];
      window.operations ??= [];
      switch(cmd) {
        case "api_key_status": return 'empty';
        case "cli_profiles": {
          const x=args.request;
          operations.push(x);
          if (x.action==="add") {
            if (window.notEmpty) throw "CLI_PROFILE_EMPTY";
            entries.push({provider:x.provider,custom:false,name:x.name,billing:x.google.kind,id:(x.google.kind==='gemini'?'a':'b').repeat(64)});
          } else if(x.action==='check' && window.cancel) throw "CLI_PROFILE_CANCEL";
          return entries;
        }
        case 'google_choices':
          operations.push({action:args.model?'levels':'choices',id:args.id});
          return args.model ? ["low","high"] : ["qa/first","qa/new"];
        case 'agent_named_models': case 'antigravity_model_levels': case 'api_key_store':
          operations.push({action:'unexpected'});throw "UNEXPECTED";
        case "agent_send":
          window.promptReviewed=args.req.text===window.reviewText;
          sent.push(cmd);return;
        case "agent_stop":sent.push(cmd);return;
        case 'agent_start':window.request=args.req;
          sent.push(cmd);return;
"""
def verify(browser,lang,width):
    data,main=seed(lang,None)
    projects=json.loads(data["unicrew.projects.v1"])
    projects[0]["conversations"][0].update(autoLevel="full",autoMode=True)
    data["unicrew.projects.v1"]=json.dumps(projects)
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK)
    with browser.new_context(locale=lang,viewport={"width":width,"height":840},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(7000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        box=page.locator("[data-boss-composer]:visible").first
        box.wait_for()
        def settings():
            page.keyboard.press("Control+,")
            page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
            mobile=page.locator(".settings-mobile-page:visible")
            if mobile.count():
                mobile.select_option("ai")
            else:
                page.locator(".settings-page-links:visible").get_by_role("button", name=
                    "AI の接続とモデル" if lang=="ja" else "AI connections & models",exact=True).first.click()
            panel=page.locator("[data-cli-profiles]:visible").first
            if not panel.evaluate("e=>e.open"):
                panel.locator(":scope > summary").click()
            return panel
        panel=settings()
        panel.locator("[data-cli-provider]").select_option("antigravity")
        add=panel.locator("[data-cli-action=add]")
        form=panel.locator("[data-cli-google]")
        expect(form.locator("[data-api-registration=gemini]")).to_be_visible()
        panel.locator("[data-cli-name]").fill("QA Fixture")
        page.evaluate("window.notEmpty=true")
        add.click()
        expect(panel.locator("[role=status]")).to_contain_text("空のフォルダ" if lang=="ja" else "empty folder")
        page.evaluate("window.notEmpty=false")
        add.click()
        rows=panel.locator("[data-cli-account=antigravity]")
        expect(rows).to_have_count(1)
        form.locator("[data-google-method]").select_option("platform")
        panel.locator("[data-cli-name]").fill("QA Cloud")
        form.locator("[data-google-project]").fill("invalid/service")
        expect(add).to_be_disabled()
        form.locator("[data-google-project]").fill("sample-project-31")
        form.locator("[data-google-location]").fill("asia-northeast1")
        add.click()
        expect(rows).to_have_count(2)
        expect(rows.locator("[data-cli-action=login]")).to_have_count(0)
        assert page.evaluate("operations.filter(x=>x.action==='add').at(-1).google")==dict(kind="platform",project="sample-project-31",location="asia-northeast1")
        assert not page.evaluate("operations.some(x=>x.action==='check')")
        assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        page.locator(".settings-overlay:visible").get_by_role("button",name="閉じる" if lang=="ja" else "Close",exact=True).first.click()
        expect(panel).not_to_be_visible()
        trigger=page.locator("[data-provider-trigger]:visible").first
        menu=page.locator("[data-provider-list]:visible").first
        for cancel in (True,False):
            page.evaluate("v=>window.cancel=v",cancel)
            trigger.click()
            menu.locator("[data-cli-entry=antigravity]").filter(has_text="QA Cloud").click()
            expect(menu).to_have_count(0)
            if cancel:
                page.wait_for_function("operations.some(x=>x.action==='check')")
                expect(trigger).not_to_contain_text("QA Cloud")
        expect(trigger).to_contain_text("QA Cloud")
        expect(trigger).to_contain_text("従量制" if lang=="ja" else "Metered")
        page.locator("[data-model-trigger]:visible").first.click()
        picker=page.locator("[data-model-menu][open]")
        picker.locator("[data-fetch-models]").click()
        picker.locator('[data-model-id="antigravity:qa/new"]').click()
        picker.locator("[data-named-levels]").click()
        picker.locator('[data-effort="low"]').click()
        picker.locator("[data-save-model]").click()
        expect(picker).to_have_count(0)
        assert not page.evaluate("sent.includes('agent_send')")
        assert page.evaluate("operations.filter(x=>['levels','choices'].includes(x.action))")==[dict(action=key,id="b"*64) for key in ["choices","levels"]]
        box.fill("QA_NO_NETWORK")
        box.press("Enter")
        if box.input_value():
            box.press("Control+Enter")
        review=page.locator('dialog[data-tool-review="qa/new"][open]')
        expect(review.locator("pre")).to_contain_text("QA_NO_NETWORK")
        assert not page.evaluate("sent.includes('agent_send')")
        if width==420:
            review.press("Escape")
            expect(review).to_have_count(0)
            page.wait_for_function("sent.includes('agent_stop')")
            assert not page.evaluate("sent.includes('agent_send')")
        else:
            review.locator("pre").evaluate("el=>window.reviewText=el.textContent")
            review.locator("[data-approve-tool]").click()
            page.wait_for_function("sent.includes('agent_send')")
            assert page.evaluate("window.promptReviewed===true")
        req=page.evaluate("({provider:request.provider,id:request.profile_id,model:request.model,effort:request.effort,mode:request.permission_mode,old:request.resume_cli_session_id})")
        assert req==dict(provider="antigravity",id="b"*64,model="uc-acp:qa/new",effort="low",mode="ask",old=None),req
        assert page.evaluate("!JSON.stringify(localStorage).includes('sample-project-31') && !operations.some(x=>x.action==='unexpected')")
        assert not errors,errors
        print(lang,width,"empty check / API / project / manual / model / effort OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
