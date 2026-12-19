"""不足の継続と更新案内を配布画面で検査。容量・CLI・OS確認は隔離した値で置き換える。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

CASES = """
      window.checks ??= { capacity:0, versions:0, updates:0 };
      switch(cmd) {
        case "background_power": return {supported:false};
        case "resource_warning":
          checks.capacity++;
          return {memory:true,disk:true};
        case "cli_versions": {
          checks.versions++;
          const row={name:"Codex",current:"0.178.0",latest:"0.179.0",update_available:true};
          return {claude:{...row,name:"Claude",update_available:false},codex:row};
        }
        case "update_cli": checks.updates++; throw "CLI_BUSY";
"""


def verify(browser,lang,width,enabled):
    data,_=seed(lang,None)
    if enabled:
        data["unicrew.settings.v2"]=json.dumps(dict(authMode="subscription",cliUpdateNotices=True))
    else:
        data["unicrew.settings.v2"]=json.dumps(dict(authMode="subscription",resourceWarnings=False))
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",CASES)
    bridge=bridge.replace("window.__TAURI_INTERNALS__ = {","""window.__TAURI_INTERNALS__ = {
      metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},""")
    with browser.new_context(locale=lang,viewport={"width":width,"height":850},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(9000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.clock.install()
        page.goto(URL)
        page.locator("[data-boss-composer]").first.wait_for()
        page.wait_for_function("!!window.checks && document.hasFocus()")
        page.wait_for_timeout(350)
        page.clock.fast_forward(9000)
        host=page.locator("[data-notice-host]")
        if not enabled:
            page.wait_for_timeout(400)
            assert page.evaluate("!checks.capacity && !checks.versions && !checks.updates")
        else:
            page.wait_for_function("checks.capacity===1 && checks.versions===1")
            expect(host).to_contain_text("0.179.0")
            expect(host).not_to_contain_text("2 GiB")
            page.clock.fast_forward(15500)
            page.wait_for_function("checks.capacity===2")
            expect(host).to_contain_text("2 GiB")
            expect(host).to_contain_text("メモリ" if lang=="ja" else "Memory")
            assert page.evaluate("checks.versions===1 && !checks.updates")
            host.get_by_role("button",name="接続の設定を開く" if lang=="ja" else "Open connection settings").click()
            panel=page.locator(".settings-overlay [data-ai-group=openai_family][open]")
            panel.wait_for()
            expect(page.get_by_test_id("setting-cliUpdateNotices")).to_be_checked()
            button=panel.get_by_role("button",name="今すぐ更新" if lang=="ja" else "Update now",exact=True)
            page.evaluate("window.rejectChange=true")
            button.click()
            page.wait_for_function("window.dialogs===1")
            assert not page.evaluate("checks.updates")
            page.evaluate("window.rejectChange=false")
            button.click()
            page.wait_for_function("checks.updates===1")
            expect(host).to_contain_text("使用中" if lang=="ja" else "in use")
            page.reload()
            page.locator("[data-boss-composer]").first.wait_for()
            page.wait_for_timeout(300)
            page.clock.fast_forward(9000)
            page.wait_for_function("checks.capacity===1")
            assert page.evaluate("!checks.versions && !checks.updates")
        assert not errors,errors
        print(lang,width,"enabled" if enabled else "off","OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for enabled in (True,False):
                    verify(browser,language,size,enabled)
        browser.close()
