"""同じ依頼を異なる作業先で進めて比べる。AIとGitは試験用の応答だけ。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright
from verify_conversation_actions import reply

COMMANDS = """
        case "branch_current":
          return window.created[args.workspace]?.branch||"main";
        case "worktree_bases":
          return [{reference:"refs/heads/"+(window.created[args.workspace]?.branch||"main"),
            commit:(window.changed&&window.created[args.workspace]?"b":"a").repeat(40)}];
        case "worktree_prepare": {
          const root="D:/qa/"+args.threadId;
          const branch="unicrew/"+args.threadId+"/compare";
          const row={workspace:root,path:root,branch,toplevel:"D:/fixture",sourceBranch:"main",start:"a".repeat(40)};
          if(args.workspace!=="D:/fixture"||args.options.base.commit!==row.start||args.options.origin||args.options.modules||window.created[root])
            throw Error("bad_folder");
          window.created[root]=row;
          return row;
        }
        case "check_worktree":
          if(!window.created[args.workspace]||args.branch!==window.created[args.workspace].branch)throw Error("changed");
          return;
        case "workspace_status":
          return {paths:[],truncated:false,history:{branch:window.created[args.workspace]?.branch||'main',commits:[]}};
        case "agent_start":
          window.launch.push(args.req);
          window.calls.push({cmd,id:args.req.session_id});return;
        case "agent_send":
          if(Object.keys(window.created).length!==window.need)throw Error("sent_early");
          window.calls.push({cmd,id:args.req.session_id,text:args.req.text});
          window.packets.push(args.req);return;
"""


def verify(browser, lang, width, changed=False):
    data, _ = seed(lang, None)
    projects = json.loads(data["unicrew.projects.v1"])
    office = projects[0]["conversations"][0]
    office["autoMode"] = True
    office["autoLevel"] = "full"
    office["staff"][0]["manual"] = "SOURCE_PRIVATE_INSTRUCTION"
    office["staff"][1]["modelChoice"] = dict(model="gpt-6.3-astra", effort="low")
    office["staff"].append(dict(office["staff"][0], id="three", lead=False, model="haiku"))
    data["unicrew.projects.v1"] = json.dumps(projects)
    data["unicrew.sendAnonymousUsage"] = "0"
    data["unicrew.offices.v1"] = json.dumps(projects[0]["conversations"])
    n = 3 if width > 1000 else 2
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", "switch (cmd) {"+COMMANDS)
    bridge = bridge.replace("window.dialogs = (", "window.shown = args.message;window.dialogs = (")
    with browser.new_context(locale=lang, viewport={"width":width,"height":920}, service_workers="block") as ctx:
        errors = []
        ctx.route("**/*", route)
        ctx.add_init_script("window.created={};window.packets=[];window.launch=[];window.need="+str(n)+";"+bridge)
        page = ctx.new_page()
        page.set_default_timeout(12500)
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(URL)
        draft = page.locator("[data-boss-composer]:visible").first
        draft.fill("Keep original draft")
        tab = page.locator(".crew-side-tabs").get_by_role("tab", name="変更" if lang=="ja" else "Changes", exact=True)
        if not tab.is_visible():
            page.locator("[data-toggle-side]:visible").first.click()
        tab.click()
        pane = page.locator("[data-compare-work]")
        pane.locator("summary").click()
        boxes = pane.locator("[data-comparison-staff]")
        expect(boxes).to_have_count(3)
        body = pane.locator("[data-compare-input]")
        submit = pane.locator("[data-compare-submit]")
        boxes.nth(0).check()
        body.fill("Find the best option")
        expect(submit).to_be_disabled()
        for index in range(1,n):
            boxes.nth(index).check()
        body.fill("SOURCE_PRIVATE_INSTRUCTION")
        expect(submit).to_be_disabled()
        body.fill("Find the best option")
        page.evaluate("window.rejectChange=true")
        submit.click()
        page.wait_for_function("window.dialogs===1")
        assert page.evaluate("!Object.keys(created).length&&!packets.length&&shown.includes('Find the best option')&&shown.includes('GPT-6.3 Astra')&&!shown.includes('SOURCE_PRIVATE_INSTRUCTION')")
        page.evaluate("x=>{window.rejectChange=false;window.changed=x}", changed)
        submit.click()
        pane.locator("[data-compare-status]").wait_for()
        assert page.evaluate("Object.keys(created).length===need"), pane.locator("[data-compare-status]").inner_text()
        cards = pane.locator("[data-compare-card]")
        expect(cards).to_have_count(n)
        if changed:
            assert page.evaluate("!packets.length&&!launch.length")
            assert body.input_value()=="Find the best option"
        else:
            page.wait_for_function("packets.length===need")
            assert page.evaluate("""launch.length===need&&new Set(launch.map(s=>s.workspace)).size===need&&
                launch.every(s=>created[s.workspace]&&s.permission_mode==='ask')&&
                packets.every(s=>s.text.includes('Find the best option'))&&
                !JSON.stringify([...launch,...packets]).includes('SOURCE_PRIVATE_INSTRUCTION')""")
            assert not body.input_value()
            for index, wire in enumerate(page.evaluate("packets.map(s=>s.session_id)")):
                reply(page, wire, "QA_CHOICE_"+str(index)+" [[完了]]")
            expect(pane.locator("[data-compare-reply]")).to_have_count(n)
            expect(pane.locator("[data-compare-stats]")).to_have_count(n)
            card = cards.filter(has_text="QA_CHOICE_1")
            card.locator("[data-compare-keep]").click()
            expect(card.locator("[data-compare-keep]")).to_be_disabled()
            if page.locator("[data-close-side]:visible").count():
                page.locator("[data-close-side]:visible").first.click()
            value = draft.input_value()
            assert "Keep original draft" in value and "> QA_CHOICE_1" in value and "QA_CHOICE_0" not in value
            assert page.evaluate("packets.length===need")
        previous = page.evaluate("JSON.parse(localStorage['unicrew.projects.v1'])[0].conversations.find(x=>x.id==='demo')")
        assert previous["staff"][0]["manual"]=="SOURCE_PRIVATE_INSTRUCTION" and previous["autoLevel"]=="full"
        assert json.loads(page.evaluate("k=>localStorage[k]",RUN+"demo"))["log"][0]["text"]=="Old question"
        assert not errors, errors
        print(lang,width,"stale" if changed else "accepted",n,flush=True)


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(headless=True)
        for locale in ("ja","en"):
            for width in (1360,420):
                verify(browser,locale,width)
                verify(browser,locale,width,True)
        browser.close()
