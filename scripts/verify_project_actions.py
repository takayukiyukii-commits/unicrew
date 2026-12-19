"""提案を受け取ってから、本人による見送り・反映と履歴の保全までを確かめる。"""
import json
from pathlib import Path

from verify_chat_recovery import RUN, expect, sync_playwright
from verify_conversation_actions import send, reply
from verify_workspace_tools import verify

PROJECTS = "unicrew.projects.v1"
STUB = """
        case 'plugin:dialog|open':
          if (!args.options?.directory) throw Error('QA_EXPECT_DIRECTORY');
          return 'D:/chosen';
        case 'plan_repository_start':
          if(args.request.url!=='https://github.com/qa/sample'||args.request.folder!=='D:/chosen')
            throw Error('QA_UNEXPECTED_SOURCE');
          return {...args.request,identity:'example',destination:'D:/chosen/sample'};
        case 'apply_repository_start':
          if(args.plan.identity!=='example')throw Error('QA_UNEXPECTED_PLAN');
          window.applied=(window.applied||0)+1;
          return args.plan.destination;
        case 'worktree_handoff_verify':
          if(args.pair.workspace!=="D:/branch"||args.pair.source!=="D:/fixture")throw Error('QA_UNEXPECTED_FOLDER');
          window.verified=true;
          return;
"""
CASES = {
    "thread_update": ("rename", {"title":"New QA name"}),
    "thread_import": ("import", {"title":"Read locally"}),
    "project_create": ("register", {"title":"Chosen project"}),
    "project_clone": ("register", {"title":"Copied project","url":"qa/sample"}),
    "project_delete": ("close", {}),
}


def project_case(action,lang):
    messages={}
    for book in ("common","chat"):
        source=Path(__file__).resolve().parents[1]/"lib"/"messages"/lang/(book+".json")
        messages.update(json.loads(source.read_text(encoding="utf8")))
    label,args=CASES[action]

    def exercise(page,use):
        def projects():
            return page.evaluate("k=>JSON.parse(localStorage.getItem(k))",PROJECTS)

        def offer():
            assert "First" in use("project_read",{},review=False)
            assert "Proposed only" in use(action,args,review=False)
            return page.get_by_role("region",name=messages["projectOffer."+label],exact=True)

        before=projects()
        previous=page.evaluate("k=>localStorage.getItem(k)",RUN+"other")
        use(action,args,False,False)
        panel=offer()
        expect(panel).to_be_visible()
        assert panel.evaluate("p=>p.scrollWidth<=p.clientWidth+1")
        panel.get_by_role("button",name=messages["projectOffer.cancel"],exact=True).click()
        expect(panel).to_have_count(0)
        assert projects()==before
        use.cancelled(action)
        panel=offer()
        expect(panel).to_be_visible()
        save=panel.get_by_role("button",name=messages["projectOffer.remove" if label=="close" else "projectOffer.save"],exact=True)
        expect(save).to_be_disabled()
        assert not page.evaluate("window.applied")
        reply(page,send(page,1)["id"])
        if label=="import":
            selector=panel.locator("input[type=file]")
            invalid={"name":"test.json","mimeType":"application/json","buffer":b'{"wrong":true}'}
            selector.set_input_files(invalid)
            expect(panel.get_by_role("alert")).to_be_visible()
            expect(save).to_be_disabled()
            payload=dict(source=dict(environmentId="QA",threadId="one",handoffId="unique"),manual="DO_NOT_SHARE",
                         autoLevel="full",workspace="D:/unused",
                         messages=[dict(role="user",text="Past note",createdAt="2026-01-01T00:00:00Z"),
                                   dict(role="assistant",text="Past answer",createdAt="2026-01-01T00:00:05Z")])
            selector.set_input_files(dict(invalid,buffer=json.dumps(payload).encode()))
        elif label=="close":
            expect(save).to_be_disabled()
            panel.locator("input[type=checkbox]").check()
        elif action=="project_create":
            panel.get_by_role("button",name=messages["projectOffer.pick"],exact=True).click()
        elif action=="project_clone":
            panel.locator("[data-repo-start]").click()
            dialog=page.locator("[data-repo-dialog]")
            expect(dialog.locator('input[type=text]')).to_have_value("https://github.com/qa/sample")
            dialog.get_by_role("button",name=messages["repo.parent"],exact=True).click()
            dialog.get_by_role("button",name=messages["repo.preview"],exact=True).click()
            apply=dialog.get_by_role("button",name=messages["repo.applyClone"],exact=True)
            expect(apply).to_be_visible()
            assert not page.evaluate("window.applied")
            apply.click()
            expect(dialog).not_to_be_visible()
            assert page.evaluate("window.applied")==1
        expect(save).to_be_enabled()
        save.click()
        expect(panel).to_have_count(0)
        after=projects()
        entries=[o for p in after for o in p["conversations"]]
        if action=="project_delete":
            assert len(after)==1 and after[0].get("unregistered") and len(entries)==2
        elif action=="thread_update":
            assert next(o for o in entries if o["id"]=="demo")["name"]==args["title"]
        else:
            new=next(o for o in entries if o["name"]==args["title"])
            dest={"thread_import":"D:/fixture","project_create":"D:/chosen","project_clone":"D:/chosen/sample"}
            assert new["workspace"]==dest[action] and new["autoLevel"]=="ask" and not new["autoMode"]
            assert all("DO_NOT_SHARE" not in (member.get("manual") or "") for member in new["staff"])
            if label=="import":
                raw=page.evaluate("k=>localStorage.getItem(k)",RUN+new["id"])
                assert "DO_NOT_SHARE" not in raw and "D:/unused" not in raw
                assert json.loads(raw)["importedChat"]["messages"]==payload["messages"]
        assert previous==page.evaluate("k=>localStorage.getItem(k)",RUN+"other")
        assert page.evaluate("calls.filter(c=>c.cmd==='agent_send').length===1")
        use.applied(action)
    return exercise


def original(data):
    projects=json.loads(data[PROJECTS])
    offices=projects[0]["conversations"]
    offices[0]["staff"][0]["manual"]="DO_NOT_SHARE"
    data[PROJECTS]=json.dumps(projects)
    data["unicrew.offices.v1"]=json.dumps(offices)


def pair(data):
    projects=json.loads(data[PROJECTS])
    offices=projects[0]["conversations"]
    offices[0]["parkedWorktree"]=dict(source="D:/fixture",workspace="D:/branch",branch="qa-check",root="D:/fixture")
    data[PROJECTS]=json.dumps(projects)
    data["unicrew.offices.v1"]=json.dumps(offices)


def worktree(page,use):
    use("worktree_handoff",{},False)
    assert not page.evaluate("window.verified")
    assert json.loads(use("worktree_handoff",{}))["queued"]
    expect(page.locator("[data-after-request]")).to_be_visible()
    assert not page.evaluate("window.verified")
    reply(page,send(page,1)["id"])
    page.wait_for_function("""k=>window.verified&&JSON.parse(localStorage.getItem(k)).flatMap(p=>p.conversations)
       .some(o=>o.id==='demo'&&o.workspace==='D:/branch'&&o.worktree?.branch==='qa-check')""",arg=PROJECTS)
    assert page.evaluate("k=>localStorage.getItem(k).includes('Old question')",RUN+"demo")
    use.applied("worktree_handoff")


if __name__=="__main__":
    with sync_playwright() as driver:
        browser=driver.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for name in CASES:
                    print(name,flush=True)
                    verify(browser,language,size,project_case(name,language),STUB,arrange=original)
                verify(browser,language,size,worktree,STUB,arrange=pair)
        browser.close()
