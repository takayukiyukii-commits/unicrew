"""本人の二台から空きと優先度で選び、選んだ一台だけに内容を渡す。"""
import json

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright
from verify_owner_link import HOST, ACTIONS

PEERS = """
          case 'peers':return window.pcs;
          case 'peer':{
            const msg=r.request;
            const i=pcs.findIndex(o=>o.link===r.id);
            if (i<0) throw Error("unknown peer");
            if (msg.action==="capacity"){
              if('text' in msg ||'title' in msg||!/^[a-f0-9]{64}$/.test(msg.project))throw Error("invalid probe");
              probes.push(msg);
              return {status:'ready',weight:i===0?2:3,cpu:i===0?70:90,ram:i===0?90:50};
            }
            if(msg.action==="assignment"){
              submitted.push({...msg,i});return {status:'pending'};
            }
            if(msg.action==="assignmentState"&&submitted[0].receipt===msg.receipt&&i===1){
              answered++;return {status:"received"};
            }
            throw Error("unexpected request");
          }
"""
FAKE = """
  window.pcs=["QA_Desk","QA_Lab"].map(label=>({id:crypto.randomUUID(),link:crypto.randomUUID(),label,
    state:'active',available:true,expires:new Date(Date.now()+600000).toISOString()}));
  window.submitted=[];window.answered=0;window.probes=[];
  const nativeInterval=window.setInterval;
  window.setInterval=(fn,ms,...a)=>nativeInterval(fn,ms===3500?300:ms,...a);
"""
NATIVE = """
  case 'device_job_key':return window.different?"b".repeat(64):"a".repeat(64);
  case 'resource_snapshot':return {cpu_percent:10,memory_percent:20,free_bytes:null};
"""


def verify(browser, lang, width):
    errors=[]
    data,run=seed(lang,None)
    run["log"].append(dict(id="private",kind="boss",staffId=None,text="password: QA_ONLY_THIS_PC",at=8))
    data[RUN+"demo"]=json.dumps(run)
    handlers=ACTIONS.replace("case 'peers':return [];",PEERS)
    bridge=BRIDGE.replace("window.sent = [];", "window.sent = [];"+HOST+FAKE).replace("switch (cmd) {","switch(cmd){"+NATIVE+handlers)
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
        block=page.locator("[data-device-jobs]")
        block.locator("summary").click()
        weight=block.locator("[data-job-weight]")
        expect(weight).to_have_value("0")
        task=block.locator("[data-job-text]")
        find=block.locator("[data-job-find]")
        choice=block.locator("[data-job-selected]")
        send=block.locator("[data-job-send]")
        block.locator("[data-job-title]").fill("New task")
        task.fill("secret: QA_ONLY_THIS_PC")
        find.click()
        expect(block.locator("[role=alert]")).to_be_visible()
        assert not page.evaluate("probes.length")
        task.fill("Count the lines")
        weight.select_option("3")
        find.click()
        expect(choice).to_contain_text("このPC" if lang=="ja" else "This PC")
        expect(block.locator("li")).to_have_count(3)
        weight.select_option("0")
        expect(send).to_have_count(0)
        find.click()
        expect(choice).to_contain_text("QA_Lab")
        assert block.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        page.evaluate("window.rejectChange=true")
        send.click()
        page.wait_for_function("window.dialogs===1")
        expect(send).to_be_enabled()
        assert not page.evaluate("submitted.length")
        page.evaluate("window.rejectChange=false;window.different=true")
        send.click()
        expect(page.locator("[data-job-notice=failed]")).to_be_visible(timeout=15000)
        assert not page.evaluate("submitted.length")
        expect(task).to_have_value("Count the lines")
        page.evaluate("window.different=false")
        find.click()
        expect(choice).to_contain_text("QA_Lab")
        send.click()
        expect(page.locator("[data-job-result=received]")).to_be_visible(timeout=12000)
        assert page.evaluate("""submitted.length===1&&submitted[0].i===1&&submitted[0].text==='Count the lines'
          &&probes.length===6&&answered===1&&probes.every(p=>p.provider==='claude')
          &&!JSON.stringify([submitted,probes]).includes("QA_ONLY_THIS_PC")&&!sent.includes("agent_send")""")
        page.locator("[data-job-dismiss]").click()
        expect(task).to_have_value("")
        assert not errors,errors
        print(lang,width,"ranking, consent, revision change, one recipient, status OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser,language,viewport)
        browser.close()
