"""日英の入力候補、名前で開く操作、木を更新した後の開閉と会話への追加を確認する。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

MOCK = r"""
        case 'plugin:window|get_all_windows': return ['main','editor'];
        case 'plugin:event|emit':
          if (args.event==='editor://open-tab') window.editorPath=args.payload.path;
          return;
        case 'project_file_names': {
          const term = args.query.toLowerCase();
          (window.nameCalls ??= []).push([args.channel,args.workspace,term]);
          if(term==='old'){
            await new Promise(resolve=>setTimeout(resolve,740));
            return {paths:['old.md'],truncated:false,skipped:0};
          }
          if(args.channel==='draft' && window.slow) await new Promise(resolve=>setTimeout(resolve,1200));
          return {paths:['docs/Report for QA.md','japan/report.txt','src/code.ts','../report.md','.env']
            .filter(p=>p.toLowerCase().includes(term)),truncated:false,skipped:0};
        }
        case 'list_directory':
          (window.treeVisits ??= []).push(args.path);
          if(args.path==='D:/fixture')return [{name:'docs',path:'D:/fixture/docs',is_dir:true}];
          return [{name:'Report for QA.md',path:'D:/fixture/docs/Report for QA.md',is_dir:false}];
"""


def verify(browser, lang, width):
    errors = []
    data, _ = seed(lang, None)
    bridge = BRIDGE.replace("DATA",json.dumps(data)).replace("case 'list_directory': return [];",MOCK)
    with browser.new_context(locale=lang,viewport={"width":width,"height":860},service_workers="block") as ctx:
        ctx.set_default_timeout(8500)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        box = page.locator("[data-boss-composer]:visible").first
        box.wait_for()
        box.fill("Check @rep")
        option = page.get_by_role("option").filter(has_text="docs/Report for QA.md")
        expect(option).to_be_visible()
        option.click()
        expect(box).to_have_value('Check @"docs/Report for QA.md" ')
        box.press("Control+p")
        dialog = page.locator("[data-file-picker]")
        search = dialog.get_by_role("combobox")
        search.fill("old")
        page.wait_for_function("window.nameCalls.some(v=>v[0]==='picker' && v[2]==='old')")
        search.fill("report")
        results=dialog.get_by_role("option")
        expect(results).to_have_count(2)
        page.wait_for_timeout(820)
        expect(results).to_have_count(2)
        expect(results.first).to_have_attribute("aria-selected","true")
        search.press("ArrowDown")
        expect(results.last).to_have_attribute("aria-selected","true")
        search.press("Enter")
        page.wait_for_function("window.editorPath==='D:/fixture/japan/report.txt'")
        dialog.wait_for(state="hidden")
        box.fill("Selected")
        page.locator("[data-toggle-files]:visible").first.click()
        panel=page.locator("[data-key-region=explorer]:visible")
        panel.get_by_title("D:/fixture/docs", exact=True).click()
        doc=panel.get_by_title("D:/fixture/docs/Report for QA.md", exact=True)
        expect(doc).to_be_visible()
        panel.get_by_role("button",name="再読み込み" if lang=="ja" else "Reload",exact=True).click()
        page.wait_for_function("window.treeVisits.filter(v=>v==='D:/fixture/docs').length>=2")
        expect(doc).to_be_visible()
        field=panel.get_by_role("combobox")
        field.fill("code")
        expect(panel.get_by_role("option")).to_have_count(1)
        expect(doc).to_be_hidden()
        field.press("Escape")
        expect(doc).to_be_visible()
        doc.click(button="right")
        panel.locator("[data-file-to-chat]").click()
        expect(box).to_have_value('Selected\n@"docs/Report for QA.md" ')
        if width>700:
            page.evaluate("window.slow=true")
            doc.click(button="right")
            panel.locator("[data-file-to-chat]").click()
            page.wait_for_function("window.nameCalls.filter(v=>v[0]==='draft').length===2")
            page.locator(".crew-project:visible").filter(has_text="Second").first.click()
            page.wait_for_function("JSON.parse(localStorage['unicrew.projects.active.v1'])==='other'")
            page.wait_for_timeout(1300)
            expect(box).to_have_value("")
        assert page.evaluate("window.nameCalls.every(v=>v[1]==='D:/fixture') && !window.sent.includes('agent_send')")
        assert not errors, errors
        print(lang,width,"file names OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser,language,viewport)
        browser.close()
