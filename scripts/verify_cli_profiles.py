"""公式 CLI の登録・担当の切り替えで、会話や許可を意図せず持ち越さない。"""
import json
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright

MOCK="""
      window.entries ??= [];
      window.operations ??= [];
      switch(cmd) {
        case "cli_profiles": {
          const x=args.request;
          operations.push(x);
          if(x.action==='add') {
            entries.push({id:"a".repeat(64),provider:x.provider,name:x.name,custom:x.custom,startup:x.startup,folder:"private-folder"});
          } else if(x.action==='check' && window.offline) throw "CLI_PROFILE_LOGIN";
          else if(x.action==='forget') window.entries = entries.filter(p=>p.id!==x.id);
          return entries;
        }
        case "profile_models": return null;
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
        def advanced():
            extra=panel.locator("[data-cli-advanced]")
            extra.locator("summary").click()
            return extra
        extra=advanced()
        expect(extra.locator("[data-cli-option]")).to_have_count(4)
        extra.locator("[data-cli-option=noSearch]").check()
        extra.locator("[data-cli-custom]").check()
        panel.locator("[data-cli-provider]").select_option("claude")
        extra=advanced()
        expect(extra.locator("[data-cli-option]")).to_have_count(5)
        expect(extra.locator("input:checked")).to_have_count(0)
        panel.locator("[data-cli-name]").fill("private/folder")
        add=panel.locator("[data-cli-action=add]")
        expect(add).to_be_disabled()
        panel.locator("[data-cli-name]").fill("QA East")
        extra.locator("[data-cli-custom]").check()
        extra.locator("[data-cli-option=noChrome]").check()
        extra.locator("[data-cli-option=noTelemetry]").check()
        add.click()
        row=panel.locator("[data-cli-account=claude]")
        expect(row).to_contain_text("QA East")
        expect(row).to_contain_text("--no-chrome")
        expect(row).to_contain_text("DISABLE_TELEMETRY=1")
        expect(extra.locator("input:checked")).to_have_count(0)
        row.locator("[data-cli-action=login]").click()
        row.locator("[data-cli-action=check]").click()
        expect(panel.locator("[role=status]")).to_contain_text("契約を確認" if lang=="ja" else "Subscription confirmed")
        assert page.evaluate("operations.filter(x=>x.action==='add')")==[dict(action="add",provider="claude",name="QA East",custom=True,startup=["noChrome","noTelemetry"])]
        assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        page.locator(".settings-overlay:visible").get_by_role("button", name="閉じる" if lang=="ja" else "Close", exact=True).first.click()
        expect(panel).not_to_be_visible()
        trigger=page.locator("[data-provider-trigger]:visible").first
        dialog=page.locator("[data-provider-list]:visible").first
        selection=dialog.locator("[data-cli-entry=claude]")
        view="JSON.parse(localStorage['unicrew.projects.v1'])[0].conversations.find(c=>c.id==='demo')"
        for state in ("offline","cancel","accept"):
            page.evaluate("s=>{window.offline=s==='offline';window.rejectChange=s==='cancel'}",state)
            trigger.click()
            dialog.locator("[data-history-select]").check()
            expect(selection).to_be_disabled()
            dialog.locator("[data-history-select]").uncheck()
            selection.click()
            expect(dialog).to_have_count(0)
            if state=="offline":
                page.wait_for_function("operations.filter(x=>x.action==='check').length===2")
            else:
                page.wait_for_function("n=>window.dialogs===n",arg=1 if state=="cancel" else 2)
            if state!="accept":
                assert not page.evaluate(view+".staff[0].cliProfile")
        expect(trigger).to_contain_text("QA East")
        now=page.evaluate(view)
        assert now["staff"][0]["cliProfile"]=="a"*64 and now["autoLevel"]=="ask" and not now["autoMode"]
        assert page.evaluate("key=>JSON.parse(localStorage.getItem(key)).log.map(m=>m.text)",RUN+"demo")==[x["text"] for x in main["log"]]
        trigger.click()
        assert not dialog.locator("[data-history-select],[data-provider-quote]").count()
        dialog.locator("[data-provider-id=claude]").click()
        expect(trigger).not_to_contain_text("QA East")
        page.wait_for_function("!("+view+".staff[0].cliProfile)")
        panel=settings()
        panel.locator("[data-cli-action=forget]").click()
        expect(panel.locator("[data-cli-account]")).to_have_count(0)
        assert page.evaluate("operations.filter(x=>x.action==='forget'||x.action==='login').map(x=>x.action)")==["login","forget"]
        assert page.evaluate("!JSON.stringify(localStorage).includes('private-folder') && !JSON.stringify(localStorage).includes('QA East')")
        assert not errors,errors
        assert page.evaluate("!sent.includes('agent_send')")
        print(lang,width,"add / sign-in / offline / cancel / change / revert / forget OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
