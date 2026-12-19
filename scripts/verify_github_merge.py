"""本人の操作で取り込む前の確認・中止・古い状態の遮断を調べる。外部には送らない。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

COMMANDS="""
        const verifyMerge=window.verifyMerge??={viewer:"tester",mode:"cancel",state:"passed",changes:[],lookups:0};
        switch(cmd){
          case "workspace_status":
            return {paths:[],history:{branch:"main",commits:[{id:"a".repeat(40),title:"Sample"}]}};
          case "github_project":return {repo:"local/demo",searchBranch:"main"};
          case "github_pull_list":return {viewer:verifyMerge.viewer,nextCursor:null,rows:[{
            number:12,url:"https://github.com/local/demo/pull/12",title:"Feature",state:"open",head:"a".repeat(40),
            author:"someone",branch:"topic",base:"main",origin:"local/demo",fork:false,labels:[],reviewers:[],
            teams:[],partial:false,review:"approved"}]};
          case "github_review":case "github_topic":{
            const head="a".repeat(40);
            const subject={id:"node-12",kind:"PullRequest",number:12,title:"Feature",url:"https://github.com/LOCAL/demo/pull/12",
              head,closed:false,isDraft:false,updatedAt:"2026-12-01",branch:"topic",fork:false,viewerCanUpdate:true,
              labels:{totalCount:0,nodes:[]},requests:null,author:{login:"other"},assignees:null,reactions:[],
              threads:{totalCount:0,nodes:[],pageInfo:{hasNextPage:false,endCursor:null}}};
            const base={subject,changesAvailable:true,viewer:verifyMerge.viewer};
            if(cmd==="github_review") return {...base,revision:"d".repeat(64)};
            ++verifyMerge.lookups;
            Object.assign(subject,{headRefName:"topic",baseRefName:"main",baseRefOid:"b".repeat(40),
              headRefOid:verifyMerge.changed?"e".repeat(40):head,isCrossRepository:false,mergeable:"MERGEABLE",
              reviewDecision:"APPROVED",merged:false,mergeQueueEntry:null,autoMergeRequest:null});
            return {...base,revision:"c".repeat(64),totalChecks:1,rollup:verifyMerge.state==="passed"?"SUCCESS":"FAILURE",
              checks:[{name:"unit",state:verifyMerge.state,job:null}]};
          }
          case "github_topic_change":{
            verifyMerge.changes.push({...args,at:Date.now()});
            if(verifyMerge.mode==="cancel") return {sent:false};
            if(verifyMerge.mode==="stale") throw "GITHUB_SUBJECT_CHANGED";
            return {sent:true,number:12,url:"https://github.com/local/demo/pull/12"};
          }
          case "github_review_change":throw Error("unexpected");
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
        page.locator("[data-github-entry=pulls]:visible").first.click()
        panel=page.locator("dialog[open] [data-merge-panel]")
        method=panel.locator("[data-merge-method]")
        check=panel.locator("[data-merge-read]")
        choice=panel.locator("[data-merge-credits]")
        timing=panel.locator("[data-merge-mode]")
        send=panel.locator("[data-merge-send]")
        detail=page.locator('dialog[open] [data-gh-detail="12"] > button')
        storage="Object.keys(localStorage).filter(k=>k.startsWith('unicrew.merge.v1.'))"
        def read():
            page.locator("dialog[open] [data-pull-list]").click()
            detail.click()
            panel.locator("summary").click()
            check.click()
        read()
        expect(method).to_have_value("merge")
        expect(choice).not_to_be_checked()
        expect(send).to_be_enabled()
        assert page.evaluate("verifyMerge.changes.length===0 && verifyMerge.lookups===1")
        method.select_option("rebase")
        expect(choice).to_have_count(0)
        timing.select_option("queue")
        expect(method).to_have_count(0)
        timing.select_option("now")
        method.select_option("squash")
        choice.check()
        assert panel.evaluate("p=>p.scrollWidth<=p.clientWidth+1")
        send.click()
        expect(panel.locator("[role=status]")).to_be_visible()
        assert not page.evaluate(storage)
        first=page.evaluate("verifyMerge.changes[0]")
        assert first["english"]==(lang=="en")
        r=first["request"]
        assert r["target"]=={"kind":"pull","number":12,"revision":"c"*64}
        assert 55000<r["expires"]-first["at"]<=60000
        assert r["change"]=={"action":"merge","method":"squash","mode":"now","removeAgentCredits":True}
        page.evaluate("verifyMerge.mode='success'")
        timing.select_option("auto")
        send.click()
        expect(panel).to_have_count(0)
        assert len(page.evaluate(storage))==1
        assert page.evaluate("verifyMerge.changes[1].request.change.mode")== "auto"
        page.evaluate("verifyMerge.state='failed'")
        read()
        expect(choice).to_be_checked()
        expect(method).to_have_value("squash")
        expect(timing).to_have_value("now")
        expect(send).to_be_disabled()
        timing.select_option("queue")
        expect(send).to_be_enabled()
        page.evaluate("verifyMerge.mode='stale'")
        send.click()
        expect(check).to_be_disabled()
        expect(send).to_have_count(0)
        assert page.evaluate("verifyMerge.changes.at(-1).request.change")=={"action":"merge","mode":"queue"}
        detail.click()
        page.evaluate("Object.assign(verifyMerge,{viewer:'different',state:'passed'})")
        read()
        expect(choice).not_to_be_checked()
        expect(method).to_have_value("merge")
        page.evaluate("verifyMerge.changed=true")
        check.click()
        expect(check).to_be_disabled()
        expect(send).to_have_count(0)
        assert page.evaluate("verifyMerge.changes.length===3 && !sent.length")
        assert not errors,errors
        print(lang,width,"merge review, cancelled, saved, CI failure, queue, account, stale OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
