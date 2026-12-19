"""手元への保存と外部への送信を区別し、確認・取消・応答不明を実画面で検査する。"""
import json
from verify_chat_recovery import BRIDGE,URL,expect,route,seed,sync_playwright

MOCK=r"""
        case "workspace_change_list":
          return {truncated:false,history:{branch:"main",commits:[{id:"a".repeat(40),title:"base"}]},paths:window.dirty?
            [{file:"chosen.md",staged:true,working:true},{file:"other.md",staged:true,working:false}]:[]};
        case "git_save_plan":
          if(args.request.items.length!==1||args.request.items[0].file!=="chosen.md"||!args.request.items[0].staged)throw Error("wrong selection");
          return {request:args.request,author:"QA",committer:"QA",fingerprint:"d".repeat(64)};
        case "git_save_selection":
          window.actions.push("commit");
          if(window.cancelSave)return null;
          window.dirty=false;
          return "a".repeat(40);
        case "git_delivery_target":
          return {source:args.source,repository:"local/demo",transport:"https",database:"D:/fixture/.git"};
        case "git_delivery_plan":
          window.actions.push("read");
          return {target:args.target,remote:{base:window.qaGitNext==="push"?"main":"stable",baseHead:"c".repeat(40),head:window.qaGitNext==="push"?"b".repeat(40):"a".repeat(40)},
            next:window.qaGitNext,commits:["a".repeat(40)],files:["chosen.md"]};
        case "git_delivery_push":
          if(args.typedBranch!=="main")throw Error("target");
          window.actions.push("push");
          if(window.failPush)throw Error("GIT_DELIVERY_UNCERTAIN");
          return true;
        case "github_project":
          return {repo:"local/demo",searchBranch:"main"};
        case "github_activity":
          window.actions.push("checkPR");
          return {items:window.existing?[{number:8,url:"https://github.com/local/demo/pull/8",base:"stable",head:"a".repeat(40),title:"Existing",state:"open",labels:[]}]:[],limited:false};
        case "github_topic_change":
          const record=args.request.change;
          if(record.action!=="createPull"||!record.draft||record.title!=="Review plan"||record.body!=="Selected items"||record.base!=="stable")throw Error("wrong PR");
          window.actions.push("create");return {sent:true,url:"https://github.com/local/demo/pull/12",number:12};
"""


def verify(browser,lang,width):
    data,_=seed(lang,None)
    errors=[]
    with browser.new_context(locale=lang,viewport={"width":width,"height":960},service_workers="block") as ctx:
        ctx.set_default_timeout(9500)
        ctx.route("**/*",route)
        bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {","switch (cmd) {"+MOCK)
        ctx.add_init_script("window.dirty=true;window.actions=[];window.qaGitNext='push';window.cancelSave=true;\n"+bridge)
        page=ctx.new_page()
        page.on("pageerror",lambda err:errors.append(str(err)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        tab=page.locator(".crew-side-tabs").get_by_role("tab",name="変更" if lang=="ja" else "Changes",exact=True)
        if not tab.is_visible():
            page.locator("[data-toggle-side]:visible").first.click()
        tab.click()
        dialog=page.locator("dialog[data-git-dialog][open]")

        def button(name):
            return dialog.locator("[data-"+name+"]")

        def close():
            button("git-close").click()
            expect(dialog).not_to_be_visible()

        def publish():
            page.locator("[data-git-next=publish]:visible").first.click()
            button("git-target").click()
            button("git-check").click()

        page.locator("[data-git-next=save]:visible").first.click()
        expect(button("save-plan")).to_be_disabled()
        dialog.locator('[data-save-file="chosen.md"]').check()
        button("save-title").fill("Save selection")
        button("save-plan").click()
        button("save-now").click()
        expect(button("save-now")).to_be_enabled()
        expect(button("git-done")).to_have_count(0)
        page.evaluate("window.cancelSave=false")
        button("save-now").click()
        expect(button("git-done")).to_contain_text("a"*40)
        close()
        assert page.evaluate("actions")==["commit","commit"]
        publish()
        expect(button("push-now")).to_be_disabled()
        button("type-branch").fill("master")
        expect(button("push-now")).to_be_disabled()
        button("type-branch").fill("main")
        expect(button("push-now")).to_be_enabled()
        close()
        assert page.evaluate("actions.at(-1)")== "read"
        page.evaluate("window.failPush=true")
        publish()
        button("type-branch").fill("main")
        button("push-now").click()
        expect(dialog.locator('[role="alert"]')).to_be_visible()
        expect(button("push-now")).to_be_disabled()
        expect(button("git-done")).to_have_count(0)
        close()
        assert page.evaluate("actions.filter(a=>a==='push').length")==1
        page.evaluate("window.failPush=false")
        publish()
        button("type-branch").fill("main")
        button("push-now").click()
        expect(button("git-done")).to_be_visible()
        close()
        page.evaluate("window.qaGitNext='createPull';window.existing=true")
        publish()
        button("pr-check").click()
        expect(dialog).to_contain_text("https://github.com/local/demo/pull/8")
        expect(button("create-pull")).to_have_count(0)
        close()
        page.evaluate("window.existing=false")
        publish()
        button("pr-check").click()
        button("pr-name").fill("Review plan")
        button("pr-body").fill("password=do-not-post")
        expect(button("create-pull")).to_be_disabled()
        button("pr-body").fill("Selected items")
        button("create-pull").click()
        expect(button("git-done")).to_contain_text("https://github.com/local/demo/pull/12")
        close()
        assert page.evaluate("actions")==["commit","commit","read","read","push","read","push","read","checkPR","read","checkPR","create"]
        assert not errors,errors
        print(lang,width,"save, cancel, default branch, lost response, push, existing and new draft PR OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser,language,viewport)
        browser.close()
