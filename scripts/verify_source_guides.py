"""公式案内は選んだものだけを開き、ログインや書き込みを勝手に始めない。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

GUIDES={
 "GitHub":"cli.github.com",
 "GitLab":"docs.gitlab.com",
 "Bitbucket Cloud":"support.atlassian.com",
 "Azure DevOps":"learn.microsoft.com",
 "Forgejo":"forgejo.org",
 "Gitea":"docs.gitea.com",
 "Linear":"linear.app",
 "Jira":"support.atlassian.com",
}
COMMANDS="""
        window.guideCalls??=[];
        switch(cmd){
          case "workspace_status":return {paths:[],history:{branch:"main",commits:[{id:"a".repeat(40),title:"Sample"}]}};
          case "github_project":throw "GITHUB_ORIGIN";
          case "open_web_page":window.guideCalls.push(new URL(args.url).hostname);return;
          case "agent_mcp_auth":case "github_topic_change":case "github_review_change":
            window.guideCalls.push("unexpected");return;
"""
def verify(browser,lang,width):
    data,_=seed(lang,None)
    data.pop(RUN+"demo")
    mock=BRIDGE.replace("DATA",json.dumps(data)).replace(
        "case 'workspace_status': return {paths:[], history:{branch:'main',commits:[]}};","").replace("switch (cmd) {",COMMANDS)
    with browser.new_context(locale=lang,viewport={"width":width,"height":830},service_workers="block") as ctx:
        ctx.set_default_timeout(6000)
        ctx.route("**/*",route)
        ctx.add_init_script(mock)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if not page.locator("[data-github-entry]:visible").count():
            page.keyboard.press("Control+b")
        page.locator("[data-github-entry]:visible").first.click()
        guide=page.locator("dialog[open] [data-source-guides]")
        guide.locator("summary").click()
        for i,(name,host) in enumerate(GUIDES.items()):
            guide.locator("select").select_option(label=name)
            expect(guide.locator("button")).to_contain_text(name)
            assert page.evaluate("guideCalls.length")==i
            guide.locator("button").click()
            page.wait_for_function("n=>guideCalls.length>=n",arg=i+1)
            assert page.evaluate("guideCalls.at(-1)")==host
        assert not errors and page.evaluate("guideCalls")==list(GUIDES.values()),errors
        assert page.evaluate("!sent.length && !window.dialogs")
        print(lang,width,"8 setup guides, no settings change OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
