"""会話のリポジトリのくわしい画面（一覧からの入口・本文・関連会話への移動）。架空の応答だけを使用し、投稿操作なし。"""
import json
import sys
from pathlib import Path
from verify_chat_recovery import BRIDGE, INBOX, URL, RUN, details, expect, github_details, route, seed, sync_playwright

MOCK = """
      window.qaGit ??= {reads:[], mutations:[]};
      if (cmd.startsWith("github_") && cmd.includes("change")) qaGit.mutations.push(cmd);
      switch(cmd) {
        """+INBOX+"""
        case "workspace_status":
          if(window.qaMode==="repo") throw Error("NOT_A_REPO");
          return {paths:[],history:{branch:"main",commits:[{id:"a".repeat(40),title:"Example"}]}};
        case "github_project":
          if(window.qaMode==="origin") throw "GITHUB_ORIGIN";
          return {repo:"local/demo",searchBranch:"main"};
        case "github_activity": {
          if (window.qaMode==="login") throw "GITHUB_MISSING";
          const pr=args.section==="pulls";
          qaGit.reads.push(args.section);
          return {items:[{number:8,title:"Window layout",labels:["review"],head:pr?"a".repeat(40):null,
            state:"open",checks:[],base:pr?"main":null,changes:null,
            url:"https://github.com/local/demo/"+(pr?"pull":"issues")+"/8"}],limited:false};
        }
        case "github_topic": {
          qaGit.reads.push("detail");
          const pr=args.kind==="pull";
          return {revision:"c".repeat(64),subject:{number:8,kind:pr?"PullRequest":"Issue",
            url:"https://github.com/local/demo/"+(pr?"pull":"issues")+"/8",
            body:"Review the desktop and mobile layouts.",author:{login:"example"},closed:false,
            headRefOid:pr?"a".repeat(40):null}};
        }
"""

def verify(browser,out,lang,width,hidden=False):
    data,_=seed(lang,None)
    if hidden:
        data["unicrew.settings.v2"]=json.dumps(dict(authMode="subscription",chatHideIssues=True))
    existing=json.dumps(["other",1],separators=(",",":"))
    current=json.dumps(["demo",1],separators=(",",":"))
    context=json.dumps(["other",1,"D:/fixture",None,None,None],separators=(",",":"))
    data["unicrew.chat-list.v1."+existing]=json.dumps(dict(links=[
        dict(kind="issue",number=8,context=context,repo="local/demo",state="open"),
        dict(kind="pull",number=8,context=context,repo="local/other",state="open",head="a"*40)
    ]))
    with browser.new_context(locale=lang,viewport=dict(width=width,height=860),service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.set_default_timeout(6000)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK))
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(e.name))
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        field.wait_for()
        card=details(page)
        if hidden:
            expect(card.locator("[data-github-entry=issues]")).to_have_count(0)
            card.locator("[data-github-entry=pulls]").click()
            expect(page.locator("dialog[data-github-inbox][open] [data-inbox-section]")).to_have_count(1)
            print("UI_GITHUB hidden OK",flush=True)
            return
        popup=page.locator("dialog[data-github-dialog][open]").first
        def open_entry(kind): github_details(page,kind)
        for error in ["repo","origin","login"]:
            page.evaluate("m=>window.qaMode=m",error)
            open_entry("issues")
            expect(popup.get_by_role("alert").first).to_be_visible()
            page.keyboard.press("Escape")
            expect(popup).to_have_count(0)
        page.evaluate("window.qaMode=null")
        for kind in ["pulls","issues"]:
            open_entry(kind)
            detail=popup.locator("[data-github-description]")
            detail.locator("button").first.click()
            expect(detail).to_contain_text("Review the desktop")
            related=detail.locator("[data-visit-link]")
            if kind=="pulls":
                expect(related).to_have_count(0)
                page.keyboard.press("Escape")
            else:
                expect(related).to_have_count(1)
                detail.get_by_role("button",name="この会話に関連付ける" if lang=="ja" else "Link this conversation").click()
                assert page.evaluate("key=>JSON.parse(localStorage.getItem(key)).links[0].kind","unicrew.chat-list.v1."+current)=="issue"
                assert popup.evaluate("e=>e.scrollWidth<=e.clientWidth+2")
                page.screenshot(path=str(out/f"issue-{lang}-{width}.png"),animations="disabled")
                related.click()
                expect(popup).to_have_count(0)
                page.wait_for_function("()=>JSON.parse(localStorage['unicrew.projects.active.v1'])==='other'")
        assert page.evaluate("qaGit.reads")==["pulls","detail","issues","detail"]
        assert not page.evaluate("qaGit.mutations.length+sent.length")
        assert not errors,errors
        print("UI_GITHUB",lang,width,"entries scope link visit OK",flush=True)

if __name__=="__main__":
    out=Path(sys.argv[1])
    out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p, p.chromium.launch() as b:
        verify(b,out,"ja",1360,hidden=True)
        for lang in ["ja","en"]:
            for width in [1360,390]: verify(b,out,lang,width)
