"""確認した報告とコメントだけを見せ、PCの操作や会話の読み取りを許可しない。"""
import json
from uuid import uuid4

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright
from verify_owner_link import HOST, ACTIONS, receive
from verify_device_jobs import FAKE

INVITATIONS = """
    case 'guestOpen':
      return {code:"04236712",expires:new Date(Date.now()+180000).toISOString()};
    case 'guestCancel':window.grants=[];return true;
    case 'checkGuest':return !window.removed&&r.id===window.grants[0]?.id&&r.scope===window.session;
    case 'revoke': window.grants=[];return true;
"""
def verify(browser, lang, width):
    errors=[]
    data,run=seed(lang,None)
    run["log"].append(dict(id="private",kind="boss",staffId=None,text="secret: QA_ONLY_THIS_PC",at=8))
    data[RUN+"demo"]=json.dumps(run)
    handlers=ACTIONS.replace("test-host",str(uuid4())).replace("window.offer();","").replace("case 'peers':return [];",INVITATIONS)
    bridge=BRIDGE.replace("window.sent = [];", "window.sent = [];"+HOST+FAKE).replace("switch (cmd) {","switch(cmd){"+handlers)
    bridge=bridge.replace("if (args.event === 'agent:event')",
        "if(args.event==='owner-link://request')receive=callbacks.get(args.handler);if (args.event === 'agent:event')")
    with browser.new_context(locale=lang,viewport={"width":width,"height":840},service_workers="block") as ctx:
        ctx.set_default_timeout(20000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge.replace("DATA",json.dumps(data)))
        page=ctx.new_page()
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        expect(page.locator("[data-boss-composer]").first).to_be_visible(timeout=26000)
        page.wait_for_timeout(850)
        page.keyboard.press("Control+Shift+p")
        palette=page.locator("[data-command-palette] input")
        palette.fill("自分の端末をつなぐ" if lang=="ja" else "Connect my devices")
        palette.press("Enter")
        page.locator("[data-device-name]").fill("QA_PC")
        page.locator("[data-device-panel] button[type=submit]").click()
        expect(page.locator("[data-pair-code]")).to_be_visible()
        page.evaluate("window.phase='matched'")
        page.locator("[data-device-confirm]").click()
        page.locator("[data-device-advanced] > summary").click()
        page.locator("[data-device-preview]").click()
        page.locator("[data-device-direct]").click()
        page.wait_for_function("typeof window.online==='function'")
        page.evaluate("window.online()")
        area=page.locator("[data-guest-invite]")
        area.locator("summary").click()
        area.locator("[data-guest-open]").click()
        expect(area.locator("[data-guest-code]")).to_have_text("04236712")
        assert "04236712" not in area.locator("[data-guest-address]").inner_text()
        assert area.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        page.evaluate("""window.grants=[{id:crypto.randomUUID(),access:'guest',key:'guestKey',code:'432194',
            name:'QA_guest',state:'pending',expires:new Date(Date.now()+600000).toISOString()}]""")
        grant=page.locator("[data-device-access=guest]")
        grant.locator("[data-device-allow]").click()
        board=page.locator("[data-guest-board]")
        expect(board).to_be_visible()
        read=lambda:receive(page,{"action":"board"},"guest")
        assert read()["lines"]==[]
        for action in ("view","send","stop","answer","transfer","topic"):
            assert receive(page,{"action":action},"guest")=={"ok":False}
        draft=board.locator("[data-guest-draft]")
        board.locator("[data-guest-insert]").click()
        assert draft.input_value().strip()
        draft.fill("QA_REPORT")
        page.evaluate("window.rejectChange=true")
        publish=board.locator("[data-guest-publish]")
        publish.click()
        expect(publish).to_be_enabled()
        assert read()["lines"]==[]
        page.evaluate("window.rejectChange=false")
        publish.click()
        expect(draft).to_have_value("")
        first=read()
        assert len(first["lines"])==1 and first["lines"][0]["text"]=="QA_REPORT"
        assert "QA_ONLY_THIS_PC" not in json.dumps(first)
        comment={"action":"comment","receipt":str(uuid4()),"text":"QA_REJECTED"}
        assert receive(page,comment,"guest")=={"ok":True}
        board.locator("[data-guest-refuse]").click()
        assert read()["declined"]==comment["receipt"]
        comment.update(text="QA_ACCEPTED",receipt=str(uuid4()))
        assert receive(page,comment,"guest")=={"ok":True}
        page.evaluate("window.removed=true")
        board.locator("[data-guest-show]").click()
        expect(board.locator("[role=alert]")).to_be_visible()
        assert len(read()["lines"])==1
        page.evaluate("window.removed=false")
        board.locator("[data-guest-show]").click()
        expect(board.locator("[data-guest-shown] li")).to_have_count(2)
        assert [line["text"] for line in read()["lines"]]==["QA_REPORT","QA_ACCEPTED"]
        assert board.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        grant.locator(":scope > button").click()
        expect(board).to_have_count(0)
        assert not page.evaluate("sent.includes('agent_send')||/QA_(ACCEPTED|REJECTED|REPORT)/.test(JSON.stringify(localStorage))")
        assert not errors,errors
        print(lang,width,"guest only, review, cancel, approval, disconnect OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for locale in ("ja","en"):
            for w in (1360,420):
                verify(browser,locale,w)
        browser.close()
