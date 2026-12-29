"""画面の組み込み。接続管理とPCの外部への通信を置き換え、実際の会話や本人のアカウントには触らない。"""
import json

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

HOST = """
  let receive;
  // 動きのない間は確認の間隔が空く。時間がたってから窓へ戻った時と同じ動きにする。
  let later=0;
  const clockNow=Date.now;
  Date.now=()=>clockNow()+later;
  window.wake=()=>{later+=130000;window.dispatchEvent(new Event('focus'))};
  window.ownerActions=[];
  window.grants=[];
  window.emitOwner=(req,auth="control",override={})=>{
    const id=window.grants.find(g=>g.access===auth)?.id??"stale";
    receive({payload:{scope:window.session,id,access:auth,request:req,ticket:"ticket",...override}});
  };
  window.results=[];
  window.offer=()=>{
    window.grants=["view","control"].map((access,i)=>({access,id:"device-"+access,
      code:"49070"+i,key:"key-"+i,name:"PC "+i,state:"pending"}));
  };
"""
ACTIONS = """
        case 'owner_link':{
          const r=args.request;
          window.ownerActions.push(r.action);
          switch(r.action) {
            case 'programInfo': case 'info': return {available:true,supported:true,signed:false,installed:true};
            case 'begin':window.phase="new";return {host:"test-host",code:"04860552"};
            case 'accept':if(r.code!=="680045")throw Error("code");window.phase="paired";return true;
            case 'share':
              if(r.ask!==true||(!r.tail&&r.direct!==true))throw Error("ask or route");
              await new Promise(ok=>window.online=ok);
              window.phase="live";window.session=r.scope;window.offer();return true;
            case 'poll':
              if(window.outage)throw Error("CONNECTION_RETRYING");
              return {phase:window.phase,direct:true,host:"test-host",code:"680045",expires:"2026-12-19T06:15:00Z",
              ended:window.endReason,closing:window.closing,
              limits:window.limits??{askOnly:false,remote:'control',outside:true},grants:structuredClone(window.grants)};
            case 'allow':window.grants.find(g=>g.id===r.id).state="active";return true;
            case 'revokeAll':window.grants=[];return true;
            case 'stop':window.grants=[];window.phase="paired";return true;
            case 'signout':window.grants=[];window.phase=null;return true;
            case 'peers':return [];
            default: throw new Error("未知の操作");
          }
        }
        case 'owner_link_reply':window.results.push(JSON.parse(JSON.stringify(args.reply)));return;
        case 'open_web_page': window.opened=args.url; return;
"""


def receive(page, request, grant="control", override=None):
    page.evaluate("([msg,mode,extra])=>window.emitOwner(msg,mode,extra)", [request, grant, override or {}])
    page.wait_for_function("window.results.length>0")
    return page.evaluate("window.results.shift()")


def verify(browser, lang, width):
    errors = []
    data, run = seed(lang, None)
    run["log"].append(dict(id="p", kind="boss", staffId=None, text="secret: QA_MUST_HIDE", at=3))
    data[RUN + "demo"] = json.dumps(run)
    data.pop("unicrew.walkthroughDone")
    bridge = BRIDGE.replace("window.sent = [];", "window.sent = [];" + HOST).replace(
        "switch (cmd) {", "switch(cmd) {" + ACTIONS).replace(
        "if (args.event === 'agent:event')",
        "if(args.event==='owner-link://request')receive=callbacks.get(args.handler);if (args.event === 'agent:event')")
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840}, service_workers="block") as ctx:
        ctx.set_default_timeout(16000)
        ctx.route("**/*", route)
        ctx.add_init_script(bridge.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        # 一部の人で試している間、初回の案内と会話の見出しに入口を出さない（押しても使えないため）。
        page.locator("[data-walkthrough]").wait_for()
        expect(page.locator("[data-device-login], [data-owner-active]")).to_have_count(0)
        panel = page.locator("[data-device-panel]")
        assert page.evaluate("window.ownerActions") == []
        page.evaluate("localStorage.setItem('unicrew.walkthroughDone','v1')")
        page.reload()
        expect(page.locator("[data-boss-composer]").first).to_be_visible()
        page.keyboard.press("Control+Shift+p")
        palette = page.locator("[data-command-palette] input")
        palette.fill("自分の端末をつなぐ" if lang == "ja" else "Connect my devices")
        palette.press("Enter")
        page.locator("[data-device-name]").fill("QA PC")
        panel.locator("button[type=submit]").click()
        expect(page.locator("[data-pair-code]")).to_have_text("04860552")
        page.evaluate("window.phase='matched'")
        expect(page.locator("[data-pair-code]")).to_have_text("680045", timeout=8500)
        page.locator("[data-device-confirm]").click()
        page.locator("[data-device-advanced] > summary").click()
        expect(page.locator("[data-owner-expiry]")).to_contain_text("2026")
        expect(page.locator("[data-share-terminal]")).not_to_be_checked()
        expect(page.locator("[data-share-alert]")).not_to_be_checked()
        page.locator("[data-device-preview]").click()
        view = page.locator("[data-device-preview-text]")
        expect(view).to_contain_text("Old question")
        assert "QA_MUST_HIDE" not in view.inner_text()
        page.evaluate("window.rejectChange=true")
        page.locator("[data-device-direct]").click()
        page.wait_for_function("window.dialogs===1")
        assert "share" not in page.evaluate("window.ownerActions")
        page.evaluate("window.rejectChange=false")
        page.locator("[data-device-direct]").click()
        expect(page.locator("[data-owner-preparing]")).to_be_visible()
        expect(page.locator("[data-device-stop]")).to_have_count(0)
        expect(page.locator("[data-device-allow]")).to_have_count(0)
        page.wait_for_function("typeof window.online==='function'")
        page.evaluate("window.online()")
        for mode in ("view", "control"):
            page.locator('[data-device-access="'+mode+'"] [data-device-allow]').click()
            expect(page.locator('[data-device-access="'+mode+'"] [data-device-allow]')).to_have_count(0)
            expect(page.locator('[data-device-access="'+mode+'"] [data-device-connected]')).to_contain_text("PC ")
        assert panel.evaluate("p=>p.scrollWidth<=p.clientWidth+2 && p.getBoundingClientRect().right<=innerWidth+1")
        page.locator("[data-owner-close]").click()
        page.evaluate("window.outage=true;window.wake()")
        expect(page.locator("[data-owner-active]")).to_have_text("再接続中" if lang=="ja" else "Reconnecting")
        page.evaluate("window.outage=false;window.wake()")
        expect(page.locator("[data-owner-active]")).to_have_text("共有中" if lang=="ja" else "Sharing")
        assert "stop" not in page.evaluate("window.ownerActions")
        snapshot = receive(page, {"action":"view"}, "view")
        assert snapshot["ok"] and "QA_MUST_HIDE" not in json.dumps(snapshot)
        assert "terminal" not in snapshot and "diff" not in snapshot
        assert not receive(page, {"action":"send", "stamp":snapshot["stamp"],"text":"blocked"},"view")["ok"]
        assert not receive(page, {"action":"view"},"control",{"scope":"wrong"})["ok"]
        active = receive(page, {"action":"view"})
        assert active["ok"] and active["canSend"]
        message = dict(action="send",stamp=active["stamp"],text="QA direct")
        assert receive(page,message)["ok"]
        assert not receive(page,message)["ok"]
        page.wait_for_function("window.sent.includes('agent_send')")
        assert page.evaluate("window.sent.filter(c=>c==='agent_send').length") == 1
        page.locator("[data-owner-active]").click()
        page.locator("[data-device-advanced] > summary").click()
        page.locator("[data-device-revoke-all]").click()
        expect(page.locator("[data-device-access]")).to_have_count(0)
        assert not receive(page, {"action":"view"})["ok"]
        page.locator("[data-device-stop]").click()
        expect(panel.locator("[data-device-start]")).to_have_count(1)
        expect(panel.locator("[data-share-terminal]")).not_to_be_checked()
        page.locator("[data-device-advanced] > summary").click()
        page.evaluate("window.online=undefined")
        page.locator("[data-device-direct]").click()
        page.wait_for_function("typeof window.online==='function'")
        page.evaluate("window.online()")
        expect(page.locator("[data-device-stop]")).to_be_visible()
        page.locator("[data-owner-close]").click()
        page.evaluate("""window.phase='paired';window.endReason='idle';window.closing=true;window.grants=[];
          window.wake()""")
        expect(page.locator("[data-owner-active]")).to_contain_text("45")
        page.locator("[data-owner-active]").click()
        expect(page.locator("[data-owner-notice]")).to_contain_text("45")
        expect(page.locator("[data-owner-expiry]")).to_contain_text("2026")
        expect(panel.locator("[data-device-start]")).to_have_count(0)
        assert page.evaluate("window.ownerActions.filter(a=>a==='stop').length") == 1
        page.evaluate("window.closing=false;window.endReason=undefined;window.wake()")
        expect(panel.locator("[data-device-start]")).to_have_count(1)
        page.evaluate("window.limits={askOnly:true,remote:'off',outside:false};window.wake()")
        expect(page.locator("[data-device-limits]")).to_be_visible(timeout=8500)
        expect(page.locator("[data-device-start]")).to_have_count(0)
        page.locator("[data-owner-close]").click()
        page.keyboard.press("Control+Shift+p")
        palette.fill("このPCのアプリとつなぐ" if lang=="ja" else "Connect an app on this PC")
        palette.press("Enter")
        expect(page.locator("[data-outside-blocked]")).to_be_visible()
        expect(page.locator("[data-outside-read]")).to_have_count(0)
        page.locator("[data-outside-close]").click()
        page.keyboard.press("Control+Shift+p")
        palette.fill("自分の端末をつなぐ" if lang=="ja" else "Connect my devices")
        palette.press("Enter")
        page.locator("[data-device-logout]").click()
        expect(page.locator("[data-device-name]")).to_be_visible()
        assert page.evaluate("window.ownerActions.includes('signout')")
        assert not errors, errors
        print(lang,width,"owner sharing OK",flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser, language, viewport)
        browser.close()
