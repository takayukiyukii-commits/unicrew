"""分岐した相談の引用を戻し、元の会話・入力先・接続と実行中の仕事を守る。"""
import json
from verify_workspace_tools import verify
from verify_chat_recovery import RUN, expect, sync_playwright


def seed_side(page):
    page.wait_for_function("!!document.querySelector('[data-boss-composer]')")
    page.evaluate("""run=>{
        const key='unicrew.projects.v1',data=JSON.parse(localStorage[key]);
        const [side,main]=data[0].conversations;
        side.sideOrigin={id:main.id,createdAt:main.createdAt,fork:true};
        localStorage[key]=JSON.stringify(data);
        const r=JSON.parse(localStorage[run+'demo']);
        r.log.push({id:'demo.origin',kind:'system',staffId:null,text:'branch origin',at:4},
           {id:'reply5',kind:'lead',staffId:'claude',text:'QA_MERGE_A',at:5},
           {id:'reply6',kind:'lead',staffId:'claude',text:'QA_MERGE_B',at:6});
        localStorage[run+'demo']=JSON.stringify(r);
    }""", RUN)
    page.reload()


def exercise(page, use):
    cmd = "thread_transfer"
    key = RUN + "other"
    initial = page.evaluate("k=>JSON.parse(localStorage[k])", key)
    use(cmd, dict(action="status"), False)
    status = json.loads(use(cmd, dict(action="status")))
    assert status["related"][0]["relation"] == "origin"
    a = next(i for i in status["replies"] if i["preview"] == "QA_MERGE_A")
    args = dict(action="merge_back", targetThreadId=status["related"][0]["thread"], sourcePoint=a["sourcePoint"])
    use(cmd, dict(args, sourcePoint="unknown"), False, False)
    use(cmd, args, False)
    assert initial == page.evaluate("k=>JSON.parse(localStorage[k])", key)
    result = json.loads(use(cmd, args))
    assert result == dict(returned=True, started=False, **{"as": "draft"})
    use(cmd, args, False, False)
    received = page.evaluate("k=>JSON.parse(localStorage[k])", key)
    assert received["log"].pop()["handoffDraft"] == "> QA_MERGE_A\n"
    assert initial == received
    assert page.evaluate("sent.filter(cmd=>cmd==='agent_send').length") == 1
    session = page.evaluate("calls.find(v=>v.cmd==='agent_send').id")
    page.evaluate("emitAgent", dict(kind="assistant_text",session_id=session,text="QA_MANUAL_REPLY [[完了]]"))
    page.evaluate("emitAgent", dict(kind="result",session_id=session,subtype="success"))
    page.wait_for_function("k=>JSON.parse(localStorage[k]).busy===false",arg=RUN+"demo")
    button = page.locator("[data-return-reply]").last
    expect(button).to_be_visible()
    page.evaluate("window.rejectChange=true")
    button.click()
    page.wait_for_function("!!window.dialogs")
    assert page.evaluate("k=>JSON.parse(localStorage[k]).log.length",key) == len(initial["log"])+1
    page.evaluate("window.rejectChange=false")
    button.click()
    expect(page.locator("[data-returned-reply]").last).to_contain_text("QA_MANUAL_REPLY")
    assert page.evaluate("sent.filter(cmd=>cmd==='agent_send').length") == 1
    assert "QA_MERGE_B" not in page.evaluate("k=>localStorage[k]",key)
    assert page.locator("[data-boss-composer]:visible").first.input_value() == ""


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja","en"):
            for width in (1360,420):
                verify(browser,lang,width,exercise,before=seed_side)
        browser.close()
