"""最初の画面から、選んだAI、別の接続先、無料の準備へ進む。CLIやインストーラは実行しない。"""
import json
from verify_chat_recovery import BRIDGE, URL, VERSION, expect, route, seed, sync_playwright

CASES = """
      if (cmd.endsWith('_install') || cmd==='agent_send' || cmd.endsWith('_login'))
        unexpected.push(cmd);
      switch(cmd) {
        case "claude_status": return {installed:false,logged_in:false,version:null};
        case "codex_status": return {installed:true,logged_in:true,version:'0.178.0'};
        case "gemini_status": return {installed:false,logged_in:false,has_api_key_env:false};
        case "acp_cli_status": return {installed:args.provider==='qwen',version:'1.4.0'};
"""


def verify(browser, lang, width, case):
    data = {"unicrew.locale":lang, "unicrew.lastSeenVersion":VERSION,
            "unicrew.settings.v2":json.dumps({"authMode":"subscription"})}
    if case=="existing":
        data,_=seed(lang,None)
        data.pop("unicrew.walkthroughDone")
    bridge = BRIDGE.replace("DATA",json.dumps(data)).replace("window.sent = [];", "window.sent=[]; window.unexpected=[];")
    bridge = bridge.replace("switch (cmd) {",CASES)
    with browser.new_context(locale=lang,viewport={"width":width,"height":720},service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(13000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        start=page.locator("[data-start-choices]")
        start.wait_for()
        assert start.evaluate("(el)=>el.scrollWidth<=el.clientWidth+2")
        expect(start.locator("[data-prepare-kind]")).to_have_count(4)
        if case in ("codex","qwen"):
            choice=page.locator("[data-start-ready]")
            expect(choice).to_have_value("codex")
            expect(choice.locator("option")).to_have_count(2)
            if case=="qwen":
                choice.select_option("qwen")
                expect(start.locator("p").first).to_contain_text("ログイン" if lang=="ja" else "sign in")
            page.locator("[data-start-with]").click()
            ai=page.locator("[data-office-setup] select:has(option[value='codex'])").first
            expect(ai).to_have_value(case)
            assert page.evaluate("!localStorage.getItem('unicrew.offices.v1') || !JSON.parse(localStorage['unicrew.offices.v1']).length")
        elif case=="existing":
            expect(page.locator("[data-start-ready]")).to_have_count(0)
            page.locator("[data-prepare-kind=openai_family]").click()
            page.locator("[data-prepared-start]").click()
            page.locator("[data-boss-composer]:visible").first.wait_for()
            assert page.evaluate("JSON.parse(localStorage['unicrew.offices.v1'])[0].staff[0].provider==='claude'")
        elif case=="prepare":
            page.locator("[data-prepare-kind=claude_family]").click()
            expect(page.locator("[data-walkthrough]")).to_have_attribute("data-walkthrough","1")
            page.locator("[data-start-back]").click()
            page.locator("[data-prepare-kind=google_family]").click()
            page.locator(".settings-overlay [data-ai-group=google_family][open]").wait_for()
        else:
            page.locator("[data-start-free]").click()
            page.get_by_text("かんたんに始める — 完全自動セットアップ" if lang=="ja" else "Easy start — fully automatic setup",exact=True).first.wait_for()
        expect(start).to_have_count(0)
        if case!="free":
            assert page.evaluate("!unexpected.length")
        assert not errors, errors
        print(lang,width,case,"OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for target in ("codex","qwen","prepare","free","existing"):
                    verify(browser,language,size,target)
        browser.close()
