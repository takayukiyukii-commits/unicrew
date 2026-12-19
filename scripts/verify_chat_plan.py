"""Claudeに計画だけを頼み、次の依頼が通常の権限に戻るまで日英の実画面で確認する。"""
import json
from verify_chat_recovery import BRIDGE, OUT, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width):
    data, _ = seed(lang, None)
    prefs = dict(authMode="subscription", conversationTools=True, workspaceTools=True, browserTools=True)
    data["unicrew.settings.v2"] = json.dumps(prefs)
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 860}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.set_default_timeout(14000)
        bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("text:args.req.text", "text:args.req.text,req:args.req")
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        entry = page.locator("[data-boss-composer]:visible").first
        entry.fill("Review the sample")
        plan = page.get_by_role("button", name="計画だけを頼む" if lang == "ja" else "Request a plan", exact=True)
        expect(plan).to_be_visible()
        plan.click()
        page.wait_for_function("calls.some(c=>c.cmd==='agent_send')")
        first = page.evaluate("calls.find(c=>c.cmd==='agent_start').req")
        assert first["permission_mode"] == "plan" and '"mode":"plan"' in first["system_prompt"]
        assert not (first.get("tool_switches") or {}).get("conversation_tools")
        expect(plan).to_have_count(0)
        example = "[[依頼:Codex]]\nIllustration\n[[/依頼]]\n[[完了]]"
        page.evaluate("emitAgent", dict(session_id=first["session_id"], kind="assistant_text", text=example))
        page.evaluate("emitAgent", dict(session_id=first["session_id"], kind="result", subtype="success"))
        expect(page.get_by_text("Illustration", exact=False).first).to_be_visible()
        expect(plan).to_be_visible()
        assert page.evaluate("calls.filter(c=>c.cmd==='agent_send').length") == 1
        entry.fill("Next task")
        entry.press("Enter")
        if entry.input_value():
            entry.press("Control+Enter")
        page.wait_for_function("calls.filter(c=>c.cmd==='agent_send').length===2")
        last = page.evaluate("calls.filter(c=>c.cmd==='agent_start').at(-1).req")
        assert last["session_id"] != first["session_id"] and last["permission_mode"] == "ask"
        assert '"mode":"work"' in last["system_prompt"]
        groups = last["tool_switches"]["tool_groups"]
        assert "browser" in groups and "device" not in groups
        body = page.evaluate("calls.filter(c=>c.cmd==='agent_send').at(-1).text")
        assert "preview_status" in body and "device_list" not in body and "request_secret" not in body
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                verify(browser, lang, width)
        browser.close()
