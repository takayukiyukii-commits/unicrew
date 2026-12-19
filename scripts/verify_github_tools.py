"""確認UIからGitHub操作を通す。実在のリポジトリ、投稿、課金、認証は使わない。"""
import json
from verify_workspace_tools import OUT, sync_playwright, verify

COMMANDS = """
        case "workspace_status":
          return {paths:[],history:{branch:"topic",commits:[{id:"a".repeat(40),title:"sample"}]}};
        case "github_project":
          return {repo:"local/demo",searchBranch:"topic"};
        case "github_activity":
          return {items:[{number:8,url:"https://github.com/local/demo/issues/8",title:"Task",state:"open",labels:["review"]}],limited:false};
        case "github_pull_list":
          return {viewer:"qa",rows:[{number:12,url:"https://github.com/local/demo/pull/12",title:"Feature",head:"a".repeat(40),
            state:"open",branch:"topic",base:"main"}],nextCursor:null};
        case "github_topic": {
          if (args.source.project.repo!=="local/demo") throw Error("Invalid repo");
          const {number,kind}=args;
          const pr=kind==="pull", url="https://github.com/local/demo/"+(pr?"pull/":"issues/")+number;
          const empty={nodes:[],totalCount:0};
          const subject={kind:pr?"PullRequest":"Issue",url,number,id:"node-"+number,title:"Example",body:"Details",
            updatedAt:"2026-11-03",closed:false,viewerCanUpdate:true,author:{login:"other"},labels:empty,
            assignees:empty,comments:{nodes:[{body:"secret: DO_NOT_SHARE",author:{login:"other"}}],totalCount:1},
            reviews:pr?empty:null,headRefOid:pr?(number===12?"a":"e").repeat(40):null,
            headRefName:pr?(number===12?"topic":"other"):null,baseRefName:pr?"main":null,merged:false,isDraft:false,isCrossRepository:false};
          return {viewer:"qa",changesAvailable:true,revision:"c".repeat(64),subject,
            checks:pr?[{name:"unit",job:{run:"42",id:"56"},state:"failed"}]:[],totalChecks:1};
        }
        case "github_review":{
          const {number,head}=args.target;
          const comments={totalCount:1,nodes:[{body:"Look at this"}]};
          const threads={totalCount:1,pageInfo:{hasNextPage:false,endCursor:null},nodes:[
            {id:"thread1",path:"src/test.ts",line:1,isResolved:false,isOutdated:false,viewerCanReply:true,viewerCanResolve:true,comments}]};
          return {viewer:"qa",changesAvailable:true,revision:"d".repeat(64),subject:{
            id:"node-"+number,kind:"PullRequest",number,url:"https://github.com/local/demo/pull/"+number,head,closed:false,
            updatedAt:"2026-11-03",viewerCanUpdate:true,isDraft:false,labels:{totalCount:0,nodes:[]},author:{login:"other"},threads}};
        }
        case "github_topic_change":
        case "github_review_change": {
          const payload=args.request??args.change;
          if (!payload.expires || Date.now()>=payload.expires) throw Error("expired");
          window.posts??=[];
          const change=payload.change??payload.choice;
          if (change.action==="createPull" && !change.draft) throw Error("draft expected");
          if (payload.target && (payload.revision??payload.target.revision)!==(args.request?"c":"d").repeat(64)) throw Error("revision");
          if (window.blockWrite) throw "GITHUB_SUBJECT_CHANGED";
          window.posts.push(change.action??change.kind);
          return args.request?{sent:true,number:payload.target?.number??21}:true;
        }
        case "github_topic_log":
          if(args.number!==12 || args.job.id!=="56" || args.job.run!=="42") throw Error("job");
          return {text:"Filtered log",filtered:true,truncated:false};
"""


def github(page, use):
    base = "https://github.com/local/demo/"
    issue = {"number": 8}
    pull = {"url": base + "pull/12"}
    pr = {"number": 12}

    def read(key=pr):
        return json.loads(use("pull_request_read", key, pages=2))

    def issue_read():
        return json.loads(use("read_issue", issue, pages=2))

    use("link_issue", {"url": "https://github.com/other/demo/issues/8"}, False, False)
    assert len(json.loads(use("list_issues", {}, pages=2))["items"]) == 1
    use("read_issue", issue, False, pages=2)
    use("comment_on_issue", dict(issue, body="Test"), False, False)
    assert issue_read()["comments"]["recent"][0]["body"] == "[withheld]"
    use("create_issue", {"title": "Example", "body": "Details"}, False)
    assert not page.evaluate("window.posts")
    use("create_issue", {"title": "Example", "body": "Details"})
    use("comment_on_issue", dict(issue, body="OK"))
    use("set_issue_state", dict(issue, state="closed"), False, False)
    issue_read()
    use("set_issue_state", dict(issue, state="closed"))
    use("link_issue", issue)
    assert len(json.loads(use("list_thread_issues", {}))["links"]) == 1
    use("unlink_issue", issue)
    assert not json.loads(use("list_thread_issues", {}))["links"]

    assert len(json.loads(use("pull_request_list", {}, pages=2))["items"]) == 1
    use("pull_request_create", {"title": "Feature", "body": "Summary", "base": "main"})
    use("link_pull_request", pull)
    use("link_pull_requests", {"urls": [base + "pull/13", base + "pull/14"]})
    assert len(json.loads(use("list_thread_pull_requests", {}))["links"]) == 3
    use("unlink_pull_requests", {"urls": [base + "pull/13", base + "pull/14"]})
    assert len(json.loads(use("list_thread_pull_requests", {}))["links"]) == 1
    use("watch_pull_request", pr)
    assert json.loads(use("list_thread_pull_requests", {}))["links"][0]["watchUntil"]
    use("unwatch_pull_request", pr)
    use("write_pull_request_guides", dict(pr, guide="Guide text"), False, False)
    assert read()["threads"][0]["id"] == "thread1"
    use("write_pull_request_guides", dict(pr, guide="Guide text"))
    assert json.loads(use("read_pull_request_guide", pr, pages=2))["guide"] == "Guide text"
    assert json.loads(use("ci_logs", dict(pr, run="42", job="56"), pages=2))["text"] == "Filtered log"
    use("ci_rerun", dict(pr, run="42", job="56"), False)
    assert not page.evaluate("posts.includes('rerun')")
    use("ci_rerun", dict(pr, run="42", job="56"))
    use("pull_request_merge", dict(pr, mode="now", method="merge"), False, False)
    read()
    use("pull_request_update", dict(pr, title="Title"))
    read()
    use("pull_request_update", dict(pr, label="QA", add=True))
    read()
    use("pull_request_respond", dict(pr, reviewThreadId="thread1", body="Reply"))
    read()
    use("pull_request_respond", dict(pr, reviewThreadId="thread1", resolved=True))
    read()
    use("pull_request_review", dict(pr, event="REQUEST_CHANGES", body="Explain"))
    read()
    page.evaluate("window.blockWrite=true")
    use("pull_request_merge", dict(pr, mode="queue"), True, accepted=False)
    assert not page.evaluate("posts.includes('merge')")
    page.evaluate("window.blockWrite=false")
    read()
    use("pull_request_merge", dict(pr, mode="queue"))
    use("unlink_pull_request", pull)
    assert not json.loads(use("list_thread_pull_requests", {}))["links"]
    assert page.evaluate("posts") == ["createIssue", "comment", "state", "createPull", "rerun",
                                     "updatePull", "label", "reply", "resolve", "review", "merge"]
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    assert not page.evaluate("Object.values(localStorage).some(text=>text.includes('DO_NOT_SHARE') && text.includes('Guide text'))")


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                verify(browser, lang, width, github, COMMANDS, settings={"githubTools": True, "reviewGuide": True})
        browser.close()
