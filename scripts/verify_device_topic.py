"""別PCの同じ話題。名前と番号だけを送り、結果を照会するまで話題を変えない。"""
import json

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright
from verify_owner_link import HOST, ACTIONS
from verify_device_jobs import FAKE

PEERS = """
          case 'peers':return window.pcs;
          case 'peer':{
            const msg=r.request;
            if (r.id!==pcs[0].link)throw Error("unknown peer");
            if (msg.action==="topic"){
              submitted.push(msg);
              if(submitted.length===1)throw Error("reply lost");
              throw Error("duplicate");
            }
            if(msg.action==="topicState"&&submitted[0].receipt===msg.receipt){
              answered++;return {status:answered===1?"pending":"received"};
            }
            throw Error("unexpected request");
          }
"""
READ = """()=>JSON.parse(localStorage.getItem('unicrew.chat-list.v1.'+JSON.stringify(['demo',1]))||'{}')"""


def verify(browser, lang, width):
    errors=[]
    data,run=seed(lang,None)
    run["log"].append(dict(id="private",kind="boss",staffId=None,text="password: QA_ONLY_THIS_PC",at=8))
    data[RUN+"demo"]=json.dumps(run)
    handlers=ACTIONS.replace("test-host","74b51c93-47d5-4c3c-97a3-6ea90846d087").replace("case 'peers':return [];",PEERS)
    bridge=BRIDGE.replace("window.sent = [];", "window.sent = [];"+HOST+FAKE).replace("switch (cmd) {","switch(cmd){"+handlers)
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
        block=page.locator("[data-device-peers]")
        block.locator("summary").click()
        block.locator("button").first.click()
        ask=block.locator("[data-device-topic]").first
        ask.locator("summary").click()
        item=ask.locator("input")
        send=ask.locator("[data-topic-send]")
        item.fill("token")
        send.click()
        expect(ask.locator("[role=alert]")).to_be_visible()
        item.fill("QA_BOTH")
        page.evaluate("window.rejectChange=true")
        send.click()
        page.wait_for_function("window.dialogs===1")
        assert not page.evaluate("submitted.length")
        page.evaluate("window.rejectChange=false")
        send.click()
        card=page.locator("[data-topic-notice]")
        expect(card.locator("[role=alert]")).to_be_visible()
        assert "topic" not in page.evaluate(READ)
        assert card.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        check=card.locator("[data-topic-check]")
        check.click()
        expect(card.locator("[role=alert]")).to_have_count(0)
        assert "topic" not in page.evaluate(READ)
        check.click()
        expect(page.locator("[data-topic-notice=done]")).to_be_visible()
        one=page.evaluate("submitted")
        assert len(one)==1 and set(one[0])=={"action","receipt","group","name"} and one[0]["name"]=="QA_BOTH"
        assert page.evaluate("answered===2&&!sent.includes('agent_send')")
        assert page.evaluate(READ)["group"]==dict(id=one[0]["group"],pcs=["QA_Desk"])
        assert not errors,errors
        print(lang,width,"approval, no content, lost reply, status, saved OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for locale in ("ja","en"):
            for w in (1360,420):
                verify(browser,locale,w)
        browser.close()
