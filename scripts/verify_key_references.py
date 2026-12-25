"""OSの保管庫や1Passwordを開かず、登録の種類だけが画面と会話へ返るかを調べる。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

CASES = """
      window.usageTest ??= { edits:0, removed:0, old:0, saved:"device" };
      switch(cmd) {
        case "get_api_key": case "get_openai_api_key": usageTest.old++; throw "no value";
        case "api_key_status": return args.slot==="openai" ? usageTest.saved : "empty";
        case "api_key_store": {
          if(args.slot!=="openai") throw "wrong slot";
          if(args.remove) {
            if(args.key!=="") throw "unexpected value";
            usageTest.removed++;
            return usageTest.saved="empty";
          }
          if(args.key!=="op://Demo Vault/Audio/Key") throw "KEY_INVALID";
          usageTest.edits++;
          return usageTest.saved="vault";
        }
"""

def verify(browser,lang,width):
    data,_=seed(lang,None)
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",CASES)
    with browser.new_context(locale=lang,viewport={"width":width,"height":840},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(9000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        field=page.get_by_test_id("setting-voiceKey")
        def open_():
            page.keyboard.press("Control+,")
            page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
            mobile=page.locator(".settings-mobile-page:visible")
            if mobile.count():
                mobile.select_option("audio")
            else:
                page.locator(".settings-page-links:visible").get_by_role("button", name=
                    "音声入力と読み上げ" if lang=="ja" else "Voice input & read aloud",exact=True).first.click()
        open_()
        expect(field).to_have_attribute("data-registration","device")
        expect(field).to_have_value("")
        expect(field).to_have_attribute("type","password")
        address="op://Demo Vault/Audio/Key"
        field.fill(address)
        field.blur()
        expect(field).to_have_attribute("data-registration","vault")
        expect(field).to_have_value("")
        page.locator(".settings-overlay").get_by_role("button",name="閉じる" if lang=="ja" else "Close",exact=True).last.click()
        field.wait_for(state="hidden")
        open_()
        expect(field).to_have_attribute("data-registration","vault")
        expect(field).to_have_value("")
        field.fill("incomplete")
        field.fill("")
        field.blur()
        assert page.evaluate("usageTest")==dict(edits=1,removed=0,old=0,saved="vault")
        remove=field.locator("xpath=ancestor::section[1]").get_by_role("button",name="この鍵を削除" if lang=="ja" else "Remove this key",exact=True)
        page.evaluate("window.rejectChange=true")
        remove.click()
        page.wait_for_function("window.dialogs>=1")
        expect(field).to_have_attribute("data-registration","vault")
        page.evaluate("window.rejectChange=false")
        remove.click()
        expect(field).to_have_attribute("data-registration","empty")
        assert page.evaluate("usageTest")==dict(edits=1,removed=1,old=0,saved="empty")
        assert address not in page.evaluate("JSON.stringify([localStorage,sessionStorage,calls,document.body.innerText])")
        assert not errors,errors
        print(lang,width,"reference, no value, empty, cancel, forget OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
