"""試験用の接続を使い、依頼・通知・待ち行列・停止の結果を配布画面で確認する。"""
import json

from verify_chat_recovery import RUN, expect, sync_playwright
from verify_workspace_tools import verify

TRIAL = """
        case 'agent_stop':
          window.stops=(window.stops||[]).concat([{id:args.req.session_id,force:!!args.req.force}]);
          if(window.failStop&&!args.req.force)throw Error('QA_STOP_FAILED');
          return;
"""


def send(page, n):
    page.wait_for_function("n=>calls.filter(c=>c.cmd==='agent_send').length >= n", arg=n)
    return page.evaluate("n=>calls.filter(c=>c.cmd==='agent_send')[n-1]", n)


def reply(page, wire, text="Done [[完了]]"):
    page.evaluate("emitAgent", dict(kind="assistant_text", session_id=wire, text=text))
    page.evaluate("emitAgent", dict(kind="result", session_id=wire, subtype="success", cost_usd=None, usage=None))


def disabled(page,use):
    use("theme_read",{},False,False)
    use("environment_read",{},False,False)
    use("environment_preferences_update",dict(changes=dict(previewWidth="phone")),False,False)
    assert page.evaluate("JSON.parse(localStorage.getItem('unicrew.settings.v2')).previewWidth") is None


def waiting(page, use):
    current = send(page, 1)["id"]
    use("send_to_user", dict(message=""), False, False)
    use("send_to_user", dict(message="QA_PROGRESS"), review=False)
    use("submit_output", dict(json='{"count":"wrong"}'), False, False)
    use("submit_output", dict(json='{"count":17}'), review=False)
    page.wait_for_function("""k=>{
        const rows=JSON.parse(localStorage.getItem(k)).log;
        return rows.some(r=>r.text==='QA_PROGRESS') && rows.some(r=>r.text.includes('"count":17'));
    }""", arg=RUN+"demo")
    use("environment_preferences_update", dict(changes=dict(previewWidth="tablet")), False, False)
    use("environment_read", {}, review=False)
    use("environment_preferences_update", dict(changes=dict(previewWidth="tablet")), review=False)
    assert page.evaluate("JSON.parse(localStorage.getItem('unicrew.settings.v2')).previewWidth")== "tablet"
    assert "tablet" in use("environment_read", {}, review=False)
    field=page.locator("[data-boss-composer]:visible").first
    for value in ("Queued A", "Queued B"):
        field.fill(value)
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        expect(field).to_have_value("")

    def queue():
        return [i["preview"] for i in json.loads(use("queue", {"action":"list"}))["pending"]]
    assert queue() == ["Queued A","Queued B"]
    use("queue", dict(action="edit", index=1,text="Ignored"), False)
    assert queue() == ["Queued A","Queued B"]
    use("queue", dict(action="down",index=1))
    assert queue() == ["Queued B","Queued A"]
    use("queue", dict(action="edit",index=1,text="Edited B"))
    use("queue", dict(action="remove",index=1), False, False)
    assert queue() == ["Edited B","Queued A"]
    use("queue", dict(action="remove",index=2))
    assert queue() == ["Edited B"]
    reply(page,current)
    assert "Edited B" in send(page,2)["text"]


def delegate(page, use):
    use("orchestrator_capabilities", {"offset":-1}, False, False)
    options=json.loads(use("orchestrator_capabilities", {}, review=False))
    assert options["delegate_task"]["maxTimeoutMs"] == 45000
    target=next(row["address"] for row in options["targets"] if row["provider"]=="codex")
    args=dict(address=target,task="Check the result",role="test",runtimeMode="approval-required",mode="wait",timeoutMs=200)
    use("delegate_task", dict(args,runtimeMode="full-access"),False,False)
    result=json.loads(use("delegate_task",args,review=False))
    assert result["timedOut"] and result["role"]=="test" and result["runtimeMode"]=="approval-required"
    task={"taskId":result["taskId"]}
    child=send(page,2)
    assert "Check the result" in child["text"] and "試験を担当" in child["text"]
    for action in ("task_status","task_cancel","background_wait"):
        use(action, dict(taskId="t-unknown-2"), False, False)
    assert json.loads(use("task_status",task,review=False))["canStop"]
    assert json.loads(use("background_wait",dict(task,seconds=0),review=False))["timedOut"]
    assert json.loads(use("task_cancel",task,review=False))["state"]=="stopped"
    page.wait_for_function("id=>window.stops?.some(v=>v.id===id&&!v.force)",arg=child["id"])
    assert json.loads(use("background_wait",dict(task,seconds=0),review=False))["status"]=="stopped"
    assert not json.loads(use("task_status",task,review=False))["canRetry"]
    use("task_resume",task,False,False)
    reply(page,child["id"],"LATE_RESULT")
    assert page.evaluate("k=>!localStorage.getItem(k).includes('LATE_RESULT')",RUN+"demo")


def threads(page,use):
    use("project_list",{},False)
    projects=json.loads(use("project_list",{}))["projects"]
    assert len(projects)==1 and projects[0]["current"] and projects[0]["conversations"]==2
    entries=json.loads(use("thread_list",{}))["conversations"]
    other=next(row["thread"] for row in entries if row["title"]=="Second")
    use("thread_force_stop",dict(thread=other),False,False)
    text="Count five letters"
    use("thread_send",dict(thread=other,text=text),False)
    use("thread_send",dict(thread=other,text=text))
    target=send(page,2)
    assert text in target["text"] and target["id"]!=send(page,1)["id"]
    page.evaluate("window.failStop=true")
    use("thread_interrupt",dict(thread=other))
    page.wait_for_function("id=>window.stops?.some(v=>v.id===id&&!v.force)",arg=target["id"])
    use("thread_force_stop",dict(thread=other),False)
    forced=json.loads(use("thread_force_stop",dict(thread=other)))
    assert forced["requested"]==forced["total"]==1
    page.wait_for_function("id=>window.stops.some(v=>v.id===id&&v.force)",arg=target["id"])
    use("thread_force_stop",dict(thread=other),False,False)
    page.evaluate("window.failStop=false")
    req=dict(title="New QA thread",text="Handle one job")
    use("thread_launch",req,False)
    started=json.loads(use("thread_launch",req))["threads"]
    assert len(started)==1 and started[0]["started"]
    single=send(page,3)
    assert req["text"] in single["text"]
    reply(page,single["id"])
    assert json.loads(use("thread_wait",dict(thread=started[0]["thread"],seconds=3)))["status"]=="idle"


if __name__=="__main__":
    with sync_playwright() as driver:
        browser=driver.chromium.launch(headless=True)
        for lang in ("ja","en"):
            for width in (1360,420):
                verify(browser,lang,width,disabled,TRIAL,settings={"settingsTools":False})
                for test in (waiting,delegate,threads):
                    verify(browser,lang,width,test,TRIAL,settings={"conversationJson":'{"count":"integer"}'})
        browser.close()
