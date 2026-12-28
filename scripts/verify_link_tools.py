"""個人用PCの道具。外部接続を模擬し、同じ手動依頼内の許可と確認画面までを通す。"""
import json

from verify_workspace_tools import expect, sync_playwright, verify

COMMANDS = """
    case 'threads_load_all':
      await new Promise(resolve=>window.releaseOlderList=resolve);
      return {threads:[],broken:[],exit_errors:[]};
    case 'owner_link':{
      const r=args.request;
      const host='89ad5798-154c-4f03-b467-9b280ad6ae0e';
      const destination='8236188e-1589-4ba3-9f44-f7d06c901fba';
      const ticket='ffc01bd5-6088-4c58-a3db-6233be8524fd';
      (window.ownerCalls??=[]).push(r.action);
      switch(r.action) {
        case 'programInfo': case 'info':return {available:true,supported:true,signed:false,installed:true};
        case 'begin':window.phase='matched';return {host,code:'00002803'};
        case 'poll':return {phase:window.phase,direct:true,host,code:'398724',grants:[]};
        case 'accept':
          if (r.code!=='398724') throw Error('number');
          window.phase='paired';return true;
        case 'peers':
          return [{id:destination,label:'My laptop',available:true,link:window.peer?ticket:null,
            state:window.peer,expires:new Date(Date.now()+1200000).toISOString()}];
        case 'invite':
          if (r.target!==destination || window.peer) throw Error('target');
          window.peer='challenge';return {id:ticket,host,code:'123456'};
        case 'revoke':
          if(r.id!==ticket)throw Error('wrong');
          window.peer=null;return true;
        default: throw new Error('unexpected');
      }
    }
    case 'open_web_page':window.address=args.url;return;
"""


def scenario(browser, lang, width, action, cancel=False):
    def before(page):
        expect(page.locator("[data-boss-composer]").first).to_be_visible()
        # 旧一覧の読み込みがまだ終わらない状態で、新しい会話の最初のキーを押す。
        page.wait_for_function("typeof window.releaseOlderList==='function'")
        page.keyboard.press("Control+Shift+p")
        bar = page.locator("[data-command-palette] input")
        bar.fill("自分の端末をつなぐ" if lang == "ja" else "Connect my devices")
        page.evaluate("window.releaseOlderList()")
        bar.press("Enter")
        page.locator("[data-device-name]").fill("QA")
        page.locator("[data-device-panel] button[type=submit]").click()
        page.locator("[data-device-confirm]").click()
        page.locator("[data-device-advanced] > summary").click()
        expect(page.locator("[data-device-preview]")).to_be_visible()
        page.locator("[data-owner-close]").click()
        page.evaluate("v=>window.peer=v", None if action == "environment_link" else "active")

    def exercise(page, use):
        use("environment_links", {}, False)
        result = use("environment_links", {})
        assert "My laptop" in result and all(v not in result for v in ("398724", "123456", "8236188e", "ffc01bd5", "89ad5798"))
        handle = json.loads(result)["devices"][0]["environmentId"]
        assert handle.startswith("pc-")
        use(action, {"environmentId": "invalid"}, False, False)
        args = {"environmentId": handle}
        if cancel:
            use(action, args, False)
            use(action, args, False, False)
            assert not page.evaluate("window.ownerCalls.some(s=>['invite','revoke','peer'].includes(s))")
            expect(page.locator("[data-device-panel]")).not_to_be_visible()
            return
        answer = use(action, args)
        assert all(v not in answer for v in ("398724", "123456", "8236188e", "ffc01bd5", "89ad5798"))
        panel = page.locator("[data-device-panel]")
        expect(panel).to_be_visible()
        assert panel.evaluate("el=>el.scrollWidth<=el.clientWidth+2")
        if action == "environment_link":
            assert page.evaluate("window.peer==='challenge' && window.address.includes('&invite=')")
        elif action == "environment_unlink":
            assert page.evaluate("window.peer===null")
        else:
            expect(panel.locator("[data-device-peers]")).to_have_attribute("open", "")
            assert "No conversation has been sent" in answer
        assert not page.evaluate("window.ownerCalls.includes('peer')")
        page.locator("[data-owner-close]").click()
        use(action, args, False, False)

    verify(browser, lang, width, exercise=exercise, commands=COMMANDS, settings={"linkTools": True}, before=before)


if __name__ == "__main__":
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(headless=True)
        for locale, size in (("ja", 1360), ("ja", 420), ("en", 1360), ("en", 420)):
            for operation in ("environment_link", "environment_unlink", "thread_handoff"):
                scenario(chromium, locale, size, operation, cancel=True)
                scenario(chromium, locale, size, operation)
        chromium.close()
