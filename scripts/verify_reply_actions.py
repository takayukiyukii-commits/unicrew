"""実際の会話本文やスキルを読み込まず、確定した返事から下書きだけを作る。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

CARD='::artifact-template{skill_name="artifact-template-brief" skill_directory="D:/test/.codex/skills/brief" display_name="Team note" artifact_kind="slack"}'
FOLLOW=':codex-followup[Review **copy**]{prompt="Prepare a review."}'
CITE=':codex-file-citation{path="out/report.md" line_range_start="2" line_range_end="7"}'
ASK="""
      window.applied??=[];
      switch (cmd) {
        case "artifact_skill_matches":
          applied.push(args);
          if(window.waitForCheck)return new Promise(ok=>window.finishCheck=ok);
          return !window.missing;
"""
def verify(browser,lang,width,direct):
    data,run=seed(lang,None)
    sample="\n\n".join(["Reply",CARD,"- "+FOLLOW,CITE,"> "+CARD,"\u0060\u0060\u0060\n"+CARD+"\n\u0060\u0060\u0060"])
    if direct:
        run["threads"]["codex"][0]["text"]=sample
    else:
        for key in ("unicrew.projects.v1","unicrew.offices.v1"):
            groups=json.loads(data[key])
            offices=groups[0]["conversations"] if key.endswith("projects.v1") else groups
            offices[0]["staff"][0].update(provider="codex",model="codex-default")
            offices[0]["staff"]=offices[0]["staff"][:1]
            data[key]=json.dumps(groups)
        run["log"][1]["text"]=sample
    data[RUN+"demo"]=json.dumps(run)
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",ASK)
    with browser.new_context(locale=lang,viewport={"width":width,"height":850},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(8500)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if direct:
            if not page.locator("aside:visible .crew-agent-row").count():
                page.keyboard.press("Control+b")
            page.locator("aside:visible").get_by_text("Codex",exact=True).first.click()
        box=page.locator("[data-chat-composer]:visible textarea").first
        tool=page.locator('[data-reply-action="template"]:visible')
        expect(tool).to_have_count(1)
        expect(tool).to_contain_text("Team note")
        expect(tool).to_contain_text("Slack")
        expect(tool).not_to_contain_text("D:/test")
        follow=page.locator('[data-reply-action="follow"]:visible')
        expect(follow).to_contain_text("Prepare a review.")
        expect(page.locator('[data-agent-body] [data-file-link]:visible').first).to_contain_text("report.md:2–7")
        assert page.evaluate("applied.length")==0
        box.fill("Original")
        add=tool.locator("button")
        page.evaluate("window.missing=true")
        add.click()
        expect(add).to_be_enabled()
        expect(box).to_have_value("Original")
        page.evaluate("window.missing=false;window.waitForCheck=true")
        add.click()
        page.wait_for_function("!!window.finishCheck")
        box.fill("New draft")
        page.evaluate("window.waitForCheck=false;finishCheck(true)")
        expect(add).to_be_enabled()
        expect(box).to_have_value("New draft")
        add.click()
        expect(add).to_be_enabled()
        text=box.input_value()
        assert text.startswith("New draft\n") and "$artifact-template-brief" in text and "D:/test" not in text, text
        assert "Slack" in text and "Team note" not in text
        assert page.evaluate("applied[2]")==dict(workspace="D:/fixture",directory="D:/test/.codex/skills/brief",skill="artifact-template-brief")
        add.click()
        expect(add).to_be_enabled()
        expect(box).to_have_value(text)
        follow.locator("button").click()
        expect(box).to_have_value(text+"Prepare a review." if text[-1].isspace() else text+"\nPrepare a review.")
        assert not page.evaluate("sent")
        saved=page.evaluate("k=>JSON.parse(localStorage[k])",RUN+"demo")
        assert (saved["threads"]["codex"][0] if direct else saved["log"][1])["text"]==sample
        assert not errors,errors
        print(lang,width,"member" if direct else "lead","card, cite, follow-up, stale, no send OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for member in (False,True):
                    verify(browser,language,size,member)
        browser.close()
