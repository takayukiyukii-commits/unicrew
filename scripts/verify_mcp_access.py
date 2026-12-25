"""MCPサーバーの登録と個人用CLIログインを実通信なしで確認する。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

MOCK="""
      window.accounts ??= [];
      switch(cmd) {
        case "agent_mcp_names": return {entries:{
          personal:{user:true,project:false,disabledInCli:false,service:"docs"},
          together:{user:true,project:true,disabledInCli:false,service:"slack"},
        },canAdd:true,partial:false};
        case "agent_mcp_auth": {
          accounts.push(args.request);
          if(window.rejectLogin)throw "MCP_DECLINED";
          return null;
        }
"""

def verify(browser,lang,width):
    data,_=seed(lang,None)
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK)
    with browser.new_context(locale=lang,viewport={"width":width,"height":840},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(8000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        box=page.locator("[data-boss-composer]:visible").first
        box.wait_for()
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile=page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("tools")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "追加の道具" if lang=="ja" else "Additional tools",exact=True).first.click()
        page.get_by_test_id("setting-mcpServers").click()
        for i,agent in enumerate(("claude","codex")):
            page.locator(f'[data-mcp-ai="{agent}"]').click()
            page.locator("[data-mcp-read]").click()
            page.locator("[data-mcp-services] > summary").click()
            expect(page.locator("[data-connector-state]")).to_have_attribute("data-connector-state","registered")
            service=page.locator('[data-mcp-access="personal"]')
            service.locator("summary").click()
            assert len(page.evaluate("accounts"))==4*i
            page.evaluate("window.rejectLogin=true")
            service.locator("[data-mcp-login]").click()
            expect(service.locator("[role=status]")).to_have_text("取り消しました。" if lang=="ja" else "Cancelled.")
            page.evaluate("window.rejectLogin=false")
            service.locator("[data-mcp-login]").click()
            expect(service.locator("[data-mcp-login]")).to_be_enabled()
            expected=dict(provider=agent,registered=True,server=dict(name="personal",value="https://docsmcp.googleapis.com/mcp/v1",kind="http"),action="login")
            assert page.evaluate("accounts.at(-1)")==expected
            service.locator("[data-mcp-logout]").click()
            expect(service.locator("[data-mcp-login]")).to_be_enabled()
            assert page.evaluate("accounts.at(-1)")==dict(expected,action="logout")
            page.locator('[data-mcp-template="slack"]').click()
            expect(page.locator("[data-connector-state]")).to_have_attribute("data-connector-state","setup")
            expect(page.locator("[data-mcp-services]")).to_contain_text("https://mcp.slack.com/mcp")
            assert not page.locator('[data-mcp-access="together"]').count()
            page.locator("[data-mcp-add] > summary").click()
            page.locator("[data-mcp-slug]").fill("weekly")
            page.locator("[data-mcp-url]").fill("https://example.test/mcp")
            page.locator("[data-mcp-save]").click()
            added=page.locator('[data-mcp-extra="uc-all-weekly"]')
            expect(added).to_have_value("off")
            custom=page.locator('[data-mcp-access="uc-all-weekly"]')
            custom.locator("summary").click()
            custom.locator("[data-mcp-login]").click()
            expect(custom.locator("[data-mcp-login]")).to_be_enabled()
            expect(added).to_have_value("off")
            assert page.evaluate("accounts.at(-1)")==dict(provider=agent,registered=False,server=dict(name="uc-all-weekly",value="https://example.test/mcp",kind="http"),action="login")
            assert len(page.evaluate("accounts"))==4*(i+1)
            assert page.locator("[data-mcp-settings]").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        assert not errors,errors
        assert not page.evaluate("sent")
        print(lang,width,"CLI profiles, collision, cancel, logout, new server disabled OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
