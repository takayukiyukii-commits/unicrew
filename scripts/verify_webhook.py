"""自分の予定に空の合図を結び、PCの確認と有効な送り先が同時にそろった時だけ動く。"""
import json

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright
from verify_owner_link import HOST, ACTIONS

SIGNAL = """
  window.signal = {id:"4969a595-68cd-4945-bbec-dc54983610e1",waiting:0,bound:false,changed:false,
     expires:new Date(Date.now()+86400000).toISOString()};
  window.takes=0;
  window.assigned=[];
  const interval=window.setInterval;
  window.setInterval=(fn,ms,...a)=>interval(fn,ms===4000?180:ms,...a);
"""
ANSWER = """
          case 'signal':
            if(r.id!==signal.id||typeof r.binding!=="string") throw Error("wrong target");
            if(JSON.stringify(r).includes("QA_ONLY")||JSON.stringify(r).includes("D:/"))throw Error("body");
            assigned.push(r.step);
            if(r.step==='bind'){signal.bound=true;return true}
            if(r.step==='off'){signal.bound=false;signal.waiting=0;return true}
            if(r.step==='take'&&signal.bound&&signal.waiting>0){takes++;signal.waiting--;return true}
            return false;
"""


def verify(browser, lang, width):
    errors=[]
    data, run=seed(lang,None)
    data[RUN+"demo"]=json.dumps(run)
    entry=dict(id="a",label="QA_ONLY_TASK",prompt="QA_ONLY_PROMPT",enabled=True,createdAt=1,
               schedule=dict(type="fixed",plan=dict(type="once",date="2099-01-01",hour=9,minute=0)),
               target=dict(id="demo",name="First",workspace="D:/fixture",root=None,branch=None))
    data["unicrew.routines.v2"]=json.dumps([entry,dict(entry,id="b",target=dict(entry["target"],id="other"),label="QA_OTHER")])
    reply="return {phase:window.phase,"
    assert ACTIONS.count(reply)==1
    actions=ACTIONS.replace("case 'allow':",ANSWER+"case 'allow':").replace(
        reply,"return {hooks:[structuredClone(window.signal)],phase:window.phase,")
    bridge=BRIDGE.replace("window.sent = [];", "window.sent = [];"+HOST+SIGNAL).replace("switch (cmd) {","switch(cmd) {"+actions)
    with browser.new_context(locale=lang,viewport={"width":width,"height":840},service_workers="block") as ctx:
        ctx.set_default_timeout(27000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge.replace("DATA",json.dumps(data)))
        page=ctx.new_page()
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        expect(page.locator("[data-boss-composer]").first).to_be_visible(timeout=24000)

        def devices():
            page.keyboard.press("Control+Shift+p")
            palette=page.locator("[data-command-palette] input")
            palette.fill("自分の端末をつなぐ" if lang=="ja" else "Connect my devices")
            palette.press("Enter")
            expect(page.locator("[data-device-panel]")).to_be_visible()

        page.wait_for_timeout(1000)
        devices()
        page.locator("[data-device-name]").fill("QA PC")
        page.locator("[data-device-panel] button[type=submit]").click()
        expect(page.locator("[data-pair-code]")).to_be_visible()
        page.evaluate("window.phase='matched'")
        page.locator("[data-device-confirm]").click()
        page.locator("[data-device-advanced] > summary").click()
        block=page.locator("[data-device-signals]")
        block.locator("summary").click()
        choices=block.locator("select")
        expect(choices.locator("option")).to_have_count(2)
        choices.select_option(index=1)
        expect(block).not_to_contain_text("QA_OTHER")
        trigger=block.locator("[data-signal-toggle]")
        page.evaluate("window.rejectChange=true")
        trigger.click()
        page.wait_for_function("window.dialogs===1")
        expect(trigger).to_be_enabled()
        assert not page.evaluate("signal.bound")
        page.evaluate("window.rejectChange=false")
        trigger.click()
        expect(block.locator("[role=status]")).to_contain_text("QA_ONLY_TASK")
        assert page.evaluate("assigned.join()")== "bind"
        assert block.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        trigger.click()
        expect(choices).to_be_visible()
        assert page.evaluate("assigned.join()")=="bind,off"
        choices.select_option(index=1)
        trigger.click()
        expect(block.locator("[role=status]")).to_contain_text("QA_ONLY_TASK")
        page.evaluate("signal.waiting=1;window.limits={outside:false,remote:'control',askOnly:false};window.wake()")
        page.wait_for_timeout(550)
        page.locator("[data-owner-close]").click()
        page.evaluate("window.wake()")
        page.wait_for_timeout(1400)
        assert page.evaluate("takes===0")
        page.evaluate("window.limits.outside=true;window.wake()")
        page.wait_for_function("sent.includes('agent_send')")
        page.wait_for_timeout(1150)
        assert page.evaluate("takes===1&&calls.filter(c=>c.cmd==='agent_send'&&c.text.includes('QA_ONLY_PROMPT')).length===1")
        assert page.evaluate("JSON.parse(localStorage['unicrew.routines.v2'])[0].enabled")
        assert not errors, errors
        print(lang,width,"review, unassign, limits, receive once, original schedule OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser,language,viewport)
        browser.close()
