"""本体の画面と架空のPC接続だけを使い、認可前後の操作を確認する。"""
import json
import sys
from pathlib import Path

from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

SETUP = """
  window.__UNICREW_WINDOW_BUTTONS__ = window.innerWidth > 1000;
  const realTime=Date.now;
  let elapsed=0;
  Date.now=()=>realTime()+elapsed;
  window.wake=()=>{elapsed+=130000;window.dispatchEvent(new Event("focus"));};
  window.access="required";window.phase="";window.calls=[];window.operations=[];
  window.simulate="disabled";
"""
ACTIONS = """
        case "plugin:updater|check":
          return {rid:20,version:"9.9.9",currentVersion:"0.12.4",body:""};
        case "plugin:updater|download":
        case "plugin:updater|install":
        case "plugin:process|restart":
          throw Error("update-not-requested");
        case "agent_permission_response":
          if(window.access!=="active") throw "DESKTOP_SIGN_IN_REQUIRED";
          (window.replied??=[]).push(args);
          return;
        case 'desktop_access':
          if(window.invalid)return {mode:"active",remainingMs:-1};
          return {mode:window.access, remainingMs:window.duration||600000};
        case 'owner_link': {
          const r=args.request;
          window.calls.push(r.action);
          switch(r.action) {
            case 'info': return {available:true,supported:true,signed:!!window.phase,installed:false};
            case 'begin':
              if(!r.label || window.phase)throw Error("CONNECTION_REFUSED");
              if(window.simulate==="disabled")throw Error("CONNECTION_DISABLED");
              window.phase="new";
              return {host:"c314c185-716d-4286-bc4f-b6d93b5150f7",code:"04860552"};
            case 'desktopLogin':
              if (Object.keys(r).length!==1) throw Error("CONNECTION_REFUSED");
              return true;
            case 'accept':
              if(r.code!=="680045"||window.phase!=="matched")throw Error("CONNECTION_REFUSED");
              window.phase="paired";return true;
            case 'poll':
              if(window.simulate==="denied"){
                window.access="required";window.phase="";
                throw Error("CONNECTION_REFUSED");
              }
              if(window.simulate==="offline")throw Error("CONNECTION_OFFLINE");
              if(window.phase==="paired" && window.simulate!=="unconfirmed")window.access="active";
              return {phase:window.phase,host:"c314c185-716d-4286-bc4f-b6d93b5150f7",
                code:"680045",grants:[],expires:new Date(Date.now()+3600000).toISOString(),
                limits:{outside:false,remote:"off",askOnly:true}};
            case 'signout':window.access="required";window.phase="";return true;
            case 'peers':return [];
            default:throw Error("unexpected-owner-action");
          }
        }
"""

def verify(browser, out, lang, width):
    data, _ = seed(lang, None)
    projects=json.loads(data["unicrew.projects.v1"])
    projects[0]["conversations"][0]["autoLevel"]="ask"
    data["unicrew.projects.v1"]=json.dumps(projects)
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("window.sent = [];", "window.sent = [];" + SETUP)
    bridge = bridge.replace("switch (cmd) {", "window.operations.push(cmd);switch (cmd) {" + ACTIONS)
    with browser.new_context(locale=lang, viewport={"width":width, "height":820}, service_workers="block") as ctx:
        ctx.set_default_timeout(6500)
        ctx.route("**/*", route)
        ctx.add_init_script(bridge + """
          if (window.__TAURI_INTERNALS__) window.__TAURI_INTERNALS__.metadata={
            currentWindow:{label:"main"},currentWebview:{label:"main"}
          };
        """)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda exc: errors.append(exc.name))
        page.goto(URL)
        modal=page.locator("[data-desktop-login][open]")
        field=modal.locator("[data-device-name]")
        draft=page.locator("[data-boss-composer]:visible").first
        field.wait_for()
        expect(draft).to_have_count(0)
        hint=modal.locator("[data-device-name-hint]")
        expect(hint).to_contain_text("見分けられる" if lang=="ja" else "tell apart")
        expect(hint).to_be_visible()
        assert field.get_attribute("aria-describedby")==hint.get_attribute("id")
        os_name=page.evaluate("navigator.platform")
        platform="Windows" if os_name.startswith("Win") else "Mac" if os_name.startswith("Mac") else "Linux"
        expect(field).to_have_value(platform if platform=="Mac" else platform+(" の PC" if lang=="ja" else " PC"))
        expect(modal.locator("button[type=submit]")).to_be_enabled()
        assert not modal.get_by_text("サインインせずに続ける" if lang=="ja" else "Continue without signing in",exact=True).count()
        page.keyboard.press("Escape")
        expect(modal).to_be_visible()
        def check_screen(step):
            current = modal.locator('li[aria-current="step"]')
            expect(current).to_have_count(1)
            assert current.evaluate("el=>Array.from(el.parentElement.children).indexOf(el)") == step
            assert modal.evaluate("""el=>el.scrollWidth<=el.clientWidth+1 &&
              el.getBoundingClientRect().right<=innerWidth+1 &&
              Array.from(el.querySelectorAll('input,button,form,h1,[data-pair-code]')).every(e=>
               e.getBoundingClientRect().left>=-1 && e.getBoundingClientRect().right<=innerWidth+1)""")
        check_screen(0)
        # 署名確認に使う既存プラグインの応答だけを架空にし、ダウンロードさせない。
        if modal.locator("[data-login-check]").count():
            modal.locator("[data-login-check]").click()
        expect(modal.locator("[data-login-install]")).to_contain_text("9.9.9")
        assert page.evaluate("operations.filter(x=>x==='plugin:updater|check').length===1")
        page.wait_for_function("document.querySelector('[data-desktop-login] img')?.naturalWidth > 0")
        if width > 1000:
            expect(modal.locator("[data-window-close]")).to_be_visible()
            expect(page.locator("[data-window-buttons]")).to_have_count(1)
            # 実窓には触れず、3操作をそれぞれ架空のWindowsへ1度だけ渡す。
            for selector,command in (("minimize","minimize"),("size","toggle_maximize"),("close","close")):
                modal.locator("[data-window-"+selector+"]").click()
                page.wait_for_function("cmd=>operations.filter(n=>n===cmd).length===1",arg="plugin:window|"+command)
            page.mouse.move(0,80)
            field.focus()
        else:
            expect(page.locator("[data-window-buttons]")).to_have_count(0)
        page.screenshot(path=str(out/f"start-{lang}-{width}.png"),animations="disabled")
        page.evaluate("document.documentElement.dataset.themeSide='dark'")
        check_screen(0)
        page.screenshot(path=str(out/f"dark-{lang}-{width}.png"),animations="disabled")
        # 通常幅と最小幅を別に残し、ファイル名も実際の描画寸法と一致させる。
        small=width if width>1000 else 328
        page.set_viewport_size({"width":small,"height":590})
        check_screen(0)
        page.screenshot(path=str(out/f"dark-{lang}-{small}x590.png"),animations="disabled")
        page.set_viewport_size({"width":width,"height":820})
        page.evaluate("document.documentElement.dataset.themeSide='light'")
        field.fill("")
        expect(modal.locator("button[type=submit]")).to_be_disabled()
        field.fill("Test PC")
        expect(modal.locator("[type=submit]")).to_be_enabled()
        page.screenshot(path=str(out/f"ready-{lang}-{width}.png"),animations="disabled")
        field.press("Enter")
        expect(modal.locator("[role=alert]")).to_contain_text("受け付けていません" if lang=="ja" else "not accepting")
        expect(draft).to_have_count(0)
        page.evaluate("window.simulate='ok'")
        field.press("Enter")
        expect(modal.locator("[data-pair-code]")).to_have_text("04860552")
        check_screen(1)
        page.screenshot(path=str(out/f"number-{lang}-{width}.png"),animations="disabled")
        assert page.evaluate("calls.includes('desktopLogin') && !operations.includes('open_web_page')")
        page.evaluate("window.phase='matched'; window.wake()")
        expect(modal.locator("[data-pair-code]")).to_have_text("680045")
        check_screen(2)
        assert not page.evaluate("operations.some(c=>['threads_load_all','agent_start','pty_spawn','get_api_key_state','workspace_status'].includes(c))")
        page.screenshot(path=str(out/f"confirm-{lang}-{width}.png"),animations="disabled")
        page.evaluate("window.simulate='unconfirmed'")
        modal.locator("[data-device-confirm]").click()
        expect(modal.locator("[role=status]")).to_be_visible()
        expect(draft).to_have_count(0)
        page.evaluate("window.simulate='ok';window.duration=2400")
        modal.get_by_role("button",name="再試行" if lang=="ja" else "Retry",exact=True).click()
        expect(modal).to_have_count(0)
        if width > 1000:
            expect(page.locator("body > [data-window-buttons]")).to_have_count(1)
        draft.fill("Keep my draft")
        page.evaluate("window.simulate='offline';window.access='required'")
        expect(modal).to_be_visible(timeout=6000)
        expect(modal.locator("[role=alert]")).to_be_visible()
        assert page.evaluate("document.activeElement.closest('[data-desktop-login]')!==null")
        page.evaluate("window.simulate='ok';window.duration=600000")
        modal.get_by_role("button",name="再試行" if lang=="ja" else "Retry",exact=True).click()
        expect(modal).to_have_count(0)
        expect(draft).to_have_value("Keep my draft")
        if width > 1000:
            # 本体の認可期限が画面側の時計よりも先に切れる。確認後に元の質問だけに答える。
            draft.fill("Test permission")
            draft.press("Enter")
            if draft.input_value():
                draft.press("Control+Enter")
            page.wait_for_function("sent.includes('agent_send')")
            wire=page.evaluate("calls.find(c=>c.cmd==='agent_send').id")
            page.evaluate("emitAgent",dict(kind="permission_request",session_id=wire,request_id="auth-1",
                          tool_name="Bash",input={"command":"echo ONCE"}))
            card=page.locator('[data-decision="permission"]')
            expect(card).to_contain_text("ONCE")
            page.evaluate("window.simulate='offline';window.access='required'")
            card.get_by_role("button",name="許可する" if lang=="ja" else "Allow",exact=True).click()
            expect(modal).to_be_visible()
            expect(modal.locator("[role=alert]")).to_be_visible()
            assert not page.evaluate("window.replied || sent.includes('agent_stop')")
            page.evaluate("window.simulate='ok';window.duration=600000")
            modal.get_by_role("button",name="再試行" if lang=="ja" else "Retry",exact=True).click()
            page.wait_for_function("window.replied?.length===1")
            assert page.evaluate("window.replied") == [{"sessionId":wire,"requestId":"auth-1","decision":"allow_once"}]
            assert not page.evaluate("sent.includes('agent_stop') || document.body.innerText.includes('DESKTOP_SIGN_IN_REQUIRED')")
            page.evaluate("emitAgent",dict(kind="assistant_text",session_id=wire,text="[[完了]]"))
            page.evaluate("emitAgent",dict(kind="result",session_id=wire,subtype="success",usage={},cost_usd=None))
            print("UI_LOGIN ongoing",lang,"denied at boundary / resumed once", flush=True)
        if lang=="ja":
            page.keyboard.press("Control+Shift+p")
            palette=page.locator("[data-command-palette] input")
            palette.fill("自分の端末をつなぐ")
            palette.press("Enter")
            page.locator("[data-device-logout]").click()
            page.wait_for_function("calls.includes('signout')")
        else:
            page.evaluate("window.simulate='denied'; window.wake()")
        expect(field).to_be_visible()
        assert not page.evaluate("calls.includes('share')")
        assert page.evaluate("sent.filter(cmd=>cmd==='agent_send').length") == int(width > 1000)
        assert page.evaluate("!operations.some(x=>['plugin:updater|download','plugin:updater|install','plugin:process|restart'].includes(x))")
        page.reload()
        expect(field).to_be_visible()
        expect(field).to_have_value("Test PC")
        expect(draft).to_have_count(0)
        page.evaluate("window.invalid=true;window.wake()")
        expect(modal.locator("[role=alert]")).to_be_visible()
        expect(draft).to_have_count(0)
        assert not errors, errors
        assert page.evaluate("!operations.some(x=>['plugin:updater|download','plugin:updater|install','plugin:process|restart'].includes(x))")
        print("UI_LOGIN",lang,width,"name update disabled number confirmation stale retry preservation signout/expiry restart invalid OK",flush=True)

if __name__ == "__main__":
    output=Path(sys.argv[1])
    output.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for locale,width in [("ja",1320),("en",390),("ja",390),("en",1320)]:
            verify(browser,output,locale,width)
        browser.close()
