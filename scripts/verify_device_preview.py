"""手元の開発ページを選択し、確認済みの一枚を本人の接続に限って渡す。"""
import json

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright
from verify_owner_link import HOST, ACTIONS
from verify_device_jobs import FAKE
from verify_preview_places import TEST as BROWSER

PREVIEW = """
          case 'previewPage':
            if(r.id!==pcs[0].link||r.scope!==window.session||r.origin!=='http://localhost:3040')throw Error('wrong site');
            return window.privatePage?'<p>password: only-on-pc</p>':
              '<!doctype html><style>h1{color:#093}</style><h1>QA_LOCAL_SITE</h1><input value="DO_NOT_SHARE">';
          case 'checkPage':return r.id===pcs[0].link&&r.scope===window.session;
          case 'peers':return window.pcs;
          case 'peer':
            if(r.id!==pcs[0].link||JSON.stringify(r.request)!=='{"action":"page"}')throw Error('wrong peer');
            window.submitted.push(r.request);
            return window.singlePage??{status:"missing"};
"""
READY = """
window.offer=()=>{window.grants=pcs.map(p=>({
  id:p.link,name:p.label,access:"transfer",state:"active",key:"device",expires:p.expires,code:"734205"
}))};
"""


def verify(browser, lang, width):
    errors=[]
    data,run=seed(lang,None)
    run["log"].append(dict(id="private",kind="boss",staffId=None,text="password: QA_ONLY_THIS_PC",at=8))
    data[RUN+"demo"]=json.dumps(run)
    handlers=ACTIONS.replace("test-host","74b51c93-47d5-4c3c-97a3-6ea90846d087").replace("case 'peers':return [];",PREVIEW)
    hooks=BROWSER.replace('if (args.event==="web-view://change")',
        "if(args.event==='owner-link://request')receive=callbacks.get(args.handler);if(args.event==='web-view://change')")
    bridge=BRIDGE.replace("window.sent = [];", "window.sent = [];"+HOST+FAKE+READY).replace(
        "switch (cmd) {","switch(cmd){"+handlers+hooks)
    with browser.new_context(locale=lang,viewport={"width":width,"height":840},service_workers="block") as ctx:
        ctx.set_default_timeout(20000)
        ctx.route("**/*",route)
        ctx.add_init_script(bridge.replace("DATA",json.dumps(data)))
        page=ctx.new_page()
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        expect(page.locator("[data-boss-composer]").first).to_be_visible(timeout=26000)
        page.wait_for_timeout(850)
        page.locator("[data-toggle-web]:visible").first.click()
        addr = page.locator("[data-web-address]:visible").first
        addr.fill("http://localhost:3040/demo?test=only-here")
        addr.press("Enter")
        page.locator("[data-web-pick]").wait_for()
        page.locator("[data-web-history]").click()
        expect(page.locator("[data-live-sites]")).to_have_text("http://localhost:3040")
        page.locator("[data-close-side]:visible").first.click()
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
        page.locator("[data-device-direct]").click()
        page.wait_for_function("typeof window.online==='function'")
        page.evaluate("window.online()")
        send=page.locator("[data-port-source]").first
        send.locator("summary").click()
        pick=send.locator("[data-page-origin]")
        expect(pick.locator("option")).to_have_count(2)
        pick.select_option("http://localhost:3040")
        send.locator("[data-page-mobile]").check()
        read=send.locator("[data-page-read]")
        page.evaluate("window.rejectChange=true")
        read.click()
        page.wait_for_function("window.dialogs===2")
        assert "previewPage" not in page.evaluate("window.ownerActions")
        page.evaluate("window.rejectChange=false;window.privatePage=true")
        read.click()
        expect(send.locator("[data-page-note=protected]")).to_be_visible()
        page.evaluate("window.privatePage=false")
        read.click()
        img=send.locator("[data-page-proof] img")
        expect(img).to_be_visible(timeout=15000)
        page.wait_for_function("document.querySelector('[data-page-proof] img')?.naturalWidth===390")
        page.evaluate("window.emitOwner({action:'page'},'transfer')")
        page.wait_for_function("window.results.length===1")
        assert page.evaluate("window.results.shift()")=={"status":"missing"}
        send.locator("[data-page-send]").click()
        expect(send.locator("[data-page-clear]")).to_be_visible()
        page.wait_for_function("window.ownerActions.includes('checkPage')")
        page.evaluate("window.emitOwner({action:'page'},'transfer',{id:pcs[1].link})")
        page.wait_for_function("window.results.length===1")
        assert page.evaluate("window.results.shift()")=={"status":"missing"}
        for status in ("ready","missing"):
            page.evaluate("window.emitOwner({action:'page'},'transfer')")
            page.wait_for_function("window.results.length===1")
            result=page.evaluate("""()=>{
              const v=window.results.shift();
              if(v.status==='ready'){
                if(Object.keys(v).sort().join()!=='image,port,status'||v.port!==3040||!v.image.startsWith('/9j/'))throw Error("payload");
                window.singlePage=v;
              }
              return v.status;
            }""")
            assert result==status
        expect(send.locator("[data-page-note=collected]")).to_be_visible()
        page.locator("[data-device-advanced] > summary").click()
        block=page.locator("[data-device-peers]")
        block.locator("summary").click()
        block.locator("button").first.click()
        collect=block.locator("[data-port-receive]").first
        collect.locator("summary").click()
        collect.locator("[data-page-fetch]").click()
        expect(collect.locator("[data-page-proof] img")).to_be_visible()
        assert page.evaluate("window.submitted")==[{"action":"page"}]
        assert page.evaluate("!JSON.stringify(localStorage).includes(singlePage.image)")
        collect.locator("[data-page-close]").click()
        expect(page.locator("[data-page-proof]")).to_have_count(0)
        assert not page.evaluate("window.sent.includes('agent_send')")
        assert not errors,errors
        print(lang,width,"reviewed page to one PC, approved once, no history OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for locale in ("ja","en"):
            for w in (1360,420):
                verify(browser,locale,w)
        browser.close()
