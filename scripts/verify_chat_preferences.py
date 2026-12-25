"""会話単位のMCP・スキルの切替と、再起動後の起動要求までを実画面で確かめる。"""
import json
from playwright.sync_api import expect, sync_playwright
from verify_chat_recovery import BRIDGE, URL, route, seed


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    script = BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", """
        switch (cmd) {
        case "agent_mcp_names": return {partial:false,entries:{helpdesk:{user:true,project:false}}};""").replace(
        "window.sent.push(cmd);", """
          if (cmd === "agent_start") window.used = args.req.tool_switches || {};
          window.sent.push(cmd);""")
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840},
                             service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(script)
        ctx.set_default_timeout(12000)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        field = page.locator("[data-boss-composer]:visible").first
        field.wait_for()
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile = page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("tools")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "追加の道具" if lang == "ja" else "Additional tools", exact=True).first.click()
        page.get_by_test_id("setting-mcpServers").click()
        page.locator("[data-mcp-scope]").select_option("chat")
        page.locator("[data-mcp-read]").click()
        server = page.locator("[data-mcp-name=helpdesk]")
        server.select_option("off")
        expect(server).to_have_value("off")
        page.locator("[data-mcp-scope]").select_option("project")
        expect(server).to_have_value("inherit")
        page.get_by_test_id("setting-agentSkills").click()
        page.locator("[data-skill-scope]").select_option("chat")
        page.locator("[data-skill-search]").fill("render")
        skill = page.locator("[data-skill-name=render]")
        skill.select_option("off")
        expect(skill).to_have_value("off")
        page.locator("[data-skill-scope]").select_option("shared")
        expect(skill).to_have_value("inherit")
        page.keyboard.press("Escape")
        page.reload()
        field.fill("List my tools")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("window.used !== undefined")
        tools = page.evaluate("window.used")
        assert tools.get("disabled_skills") == ["render"] and tools.get("disabled_mcp") == ["helpdesk"], tools
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        app = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                verify(app, language, size)
        app.close()
