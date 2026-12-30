"""右上の会話詳細。手元の配布画面を使い、PCや接続先はすべて架空の応答で確認。"""
import json
import sys
from pathlib import Path
from verify_change_review import MOCK as REVIEW
from verify_chat_recovery import BRIDGE, INBOX, URL, RUN, details, expect, github_details, route, seed, sync_playwright

MOCK="""
      switch (cmd) {
        """+INBOX+"""
        case "resource_snapshot":
          window.resources=(window.resources??0)+1;
          return {cpu_percent:24,memory_percent:52,free_bytes:null};
        case "cli_profiles":return [];
        case "workspace_change_list":window.gitReads=(window.gitReads??0)+1;
        case "workspace_status":return {paths:[{file:"test.txt",working_lines:{added:80,deleted:3,binary:false},staged:false,working:true}],
          history:{branch:"feature/layout",commits:[{id:"a".repeat(40)}]}};
        case "github_project":return {repo:"local/demo",searchBranch:"feature/layout"};
        case "github_activity":window.githubReads=(window.githubReads??0)+1;throw "GITHUB_OFFLINE";
        case "claude_status": return {installed:true,logged_in:true,version:"2.1.252"};
        case "codex_status": return {installed:true,logged_in:true,version:"0.178.0"};
        case "account_usage":
          window.quotaReads=(window.quotaReads??0)+1;return [{remaining:59,minutes:300,resetsAt:Date.now()+3600000}];
        case "project_action_start":
          window.external=(window.external??0)+1;throw "PROHIBITED";
"""
def verify(browser,out,lang,width):
    data,run=seed(lang,None)
    run["staff"]["claude"]["contextSize"]=dict(used=14802,limit=200000)
    data[RUN+"demo"]=json.dumps(run)
    data["unicrew.settings.v2"]=json.dumps(dict(authMode="subscription",
        appearance=dict(preset="dark" if lang=="en" else "default",motion="reduce")))
    with browser.new_context(locale=lang,viewport=dict(width=width,height=920),service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK))
        ctx.set_default_timeout(5000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(e.name))
        page.goto(URL)
        draft=page.locator("[data-boss-composer]:visible").first
        draft.fill("Local draft")
        toggle=page.locator("button[data-toggle-details]:visible").first
        card=page.locator("[data-thread-details-card]")
        wide=page.locator(".crew-main").evaluate("e=>e.clientWidth>=1100")
        # 広い画面では押す前から出ている。書いている途中の場所は動かさない。
        expect(card).to_have_count(1 if wide else 0)
        if wide:
            expect(draft).to_be_focused()
            toggle.click()
            expect(card).to_have_count(0)
        else:
            assert not page.evaluate("window.resources")
        toggle.focus()
        page.keyboard.press("Enter")
        expect(card).to_be_focused()
        expect(card.locator("[data-thread-detail=resources]")).to_contain_text("24%")
        expect(card).to_contain_text("feature/layout")
        assert page.evaluate("window.gitReads") <= (2 if wide else 1)
        assert card.locator("section:not(:has(svg,img))").count()==0
        assert card.locator("[data-thread-detail=servers]").count()==0
        height=card.bounding_box()["height"]
        assert height<=720,height
        card.locator("[data-thread-detail=branch] button").click()
        expect(card).to_contain_text("feature/layout")
        assert card.evaluate("e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth+1")
        inline=card.evaluate("e=>getComputedStyle(e).getPropertyValue('--details-mode').trim()==='inline'")
        assert inline==wide
        if inline: assert draft.bounding_box()["x"]+draft.bounding_box()["width"] < card.bounding_box()["x"]
        page.screenshot(path=str(out/f"details-{lang}-{width}.png"),animations="disabled")
        card.locator("[data-details-customize]").click()
        assert card.locator("[data-detail-option] label svg").count()==14
        card.locator("[data-detail-option=environment] button").last.click()
        card.locator("[data-detail-option=context] input").uncheck()
        card.locator("[data-details-customize]").click()
        expect(card.locator("[data-thread-detail=context]")).to_have_count(0)
        expect(card.locator("[data-details-customize]")).to_be_focused()
        page.keyboard.press("Escape")
        expect(toggle).to_be_focused()
        # 会話に重なる狭い画面では閉じる。横に並べている間は、Esc では消さない。
        expect(card).to_have_count(1 if wide else 0)
        if not wide: toggle.click()
        expect(card.locator("section").first).to_have_attribute("data-thread-detail","open")
        # 使用量の一覧は、開いた時だけ自動で読む。カードを出しているだけでは聞かない。
        assert not page.evaluate("window.quotaReads")
        card.locator("button[data-usage-open]").click()
        expect(page.locator("dialog[data-usage-panel]")).to_be_visible()
        expect(page.locator("dialog[data-usage-panel] [role=meter]").first).to_be_visible()
        page.keyboard.press("Escape")
        expect(card).to_be_visible()
        # GitHub の中身は、一覧から「くわしく見る」を選ぶまで読まない。
        assert not page.evaluate("window.githubReads")
        expect(github_details(page)).to_contain_text("local/demo")
        page.wait_for_function("window.githubReads===1")
        page.keyboard.press("Escape")
        details(page).locator("[data-thread-detail=threads] button").click()
        expect(page.locator("[data-side-tab=threads]:visible")).to_have_attribute("aria-selected","true")
        if page.locator("[data-close-side]:visible").count(): page.locator("[data-close-side]:visible").first.click()
        expect(draft).to_have_value("Local draft")
        details(page).locator("[data-thread-detail=scripts] button").click()
        expect(page.locator("[data-project-actions]")).to_be_visible()
        assert not page.evaluate("window.external") and not page.evaluate("sent.length")
        assert not errors,errors
        print("UI_DETAILS",lang,width,height,"inline",inline,"edit usage git threads scripts draft OK",flush=True)

def streaming(browser):
    data,run=seed("ja",None)
    project=json.loads(data["unicrew.projects.v1"])[0]
    main,child=project["conversations"]
    child["sideOrigin"]=dict(id=main["id"],createdAt=main["createdAt"])
    child["staff"]=[dict(main["staff"][1],lead=True)]
    data["unicrew.projects.v1"]=json.dumps([project])
    data["unicrew.offices.v1"]=json.dumps(project["conversations"])
    data[RUN+"other"]=json.dumps(dict(run,officeId="other",staff={"codex":dict(status="idle")}))
    with browser.new_context(locale="ja",viewport=dict(width=1840,height=920),service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK))
        ctx.set_default_timeout(6000)
        page=ctx.new_page()
        page.goto(URL)
        draft=page.locator("[data-boss-composer]:visible").first
        draft.fill("Fixture")
        draft.press("Enter")
        if draft.input_value(): draft.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        session=page.evaluate("calls.find(x=>x.cmd==='agent_send').id")
        # 最初から出ているカードをいったん閉じ、数え始めてから開き直す。
        details(page)
        page.locator("[data-toggle-details]:visible").first.click()
        page.evaluate("""key=>{
          window.reads=0;
          const get=Storage.prototype.getItem;
          Storage.prototype.getItem=function(k){if(k===key) window.reads++;return get.call(this,k)};
        }""",RUN+"other")
        details(page)
        marks=page.locator(".details-mark .agent-mark")
        expect(marks).to_have_count(2)
        assert len(set(marks.all_text_contents()))==2
        assert page.locator(".details-mark i").evaluate_all("""nodes=>nodes.length>0 && nodes.every(node=>{
            const dot=node.getBoundingClientRect(),box=node.parentElement.getBoundingClientRect();
            return dot.width===7 && dot.height===7 && dot.right-box.right===4 && dot.bottom-box.bottom===4;
        })""")
        page.wait_for_timeout(300)
        initial=page.evaluate("reads")
        assert initial>0
        for i in range(10):
            page.evaluate("emitAgent",dict(kind="assistant_text",session_id=session,text="Part"+str(i)))
            page.wait_for_timeout(70)
        expect(page.locator("body")).to_contain_text("Part9")
        final=page.evaluate("reads")
        print("UI_STREAM",initial,final,flush=True)
        assert initial==final

def forced_weekly(browser):
    data,_=seed("en",None)
    first=json.loads(data["unicrew.offices.v1"])[0]
    target=dict(id=first["id"],name=first["name"],workspace=first["workspace"],root=None,branch=None)
    data["unicrew.routines.v2"]=json.dumps([dict(id="weekly",label="Weekly report",prompt="fixture",
        target=target,enabled=False,createdAt=1,schedule=dict(type="fixed",plan=dict(type="weekly",hour=18,minute=30,days=[1,5])))])
    with browser.new_context(locale="en",viewport=dict(width=1840,height=920),forced_colors="active",service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK.replace("memory_percent:52","memory_percent:82")))
        ctx.set_default_timeout(6000)
        page=ctx.new_page()
        page.goto(URL)
        card=details(page)
        expect(card.locator("[data-thread-detail=routines]")).to_contain_text("Mon, Fri")
        expect(card.locator("[data-thread-detail=resources]")).to_contain_text("82%")
        assert card.evaluate("""e=>{
            const probe=document.createElement("span");
            probe.style.color="CanvasText";
            e.append(probe);
            const ink=getComputedStyle(probe).color;
            probe.remove();
            const active=e.querySelector(".lucide-activity");
            const bars=[...e.querySelectorAll(".details-bar > i")];
            return active && getComputedStyle(active).color===ink && bars.length>0 &&
                bars.every(b=>getComputedStyle(b).backgroundColor===ink);
        }""")
        print("UI_FORCED weekly, activity, 82% OK",flush=True)

def with_review(browser,width):
    data,_=seed("ja",None)
    with browser.new_context(locale="ja",viewport=dict(width=width,height=920),service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {","switch (cmd) {"+REVIEW))
        ctx.set_default_timeout(6000)
        page=ctx.new_page()
        page.goto(URL)
        details(page).locator("[data-thread-detail=changes] button").first.click()
        page.locator('[data-open-change="staged"]:visible').click()
        review=page.locator(".unicrew-review:visible")
        review.locator('[data-review-line="after-3"]').wait_for()
        details(page).locator("[data-thread-detail=threads] button").click()
        expect(page.get_by_text("開いている資料で",exact=False).first).to_be_visible()
        page.wait_for_function("document.activeElement.closest('.unicrew-review')")
        assert not page.evaluate("sent.length")
        print("UI_REVIEW",width,"OK",flush=True)

if __name__=="__main__":
    out=Path(sys.argv[1])
    out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p,p.chromium.launch() as b:
        for lang in ["ja","en"]:
            for width in [1840,1280,390]:
                verify(b,out,lang,width)
        for width in [1680,1920]:
            with_review(b,width)
        streaming(b)
        forced_weekly(b)
