"""同じ確認済みの依頼だけに追送し、応答不明でも再試行しないことを画面で確かめる。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, lost, prefer=False):
    data, _ = seed(lang, None)
    projects = json.loads(data["unicrew.projects.v1"])
    chat = projects[0]["conversations"][0]
    chat["autoLevel"] = "ask"
    chat["staff"] = [dict(chat["staff"][0], provider="codex", id="lead")]
    data["unicrew.projects.v1"] = json.dumps(projects)
    data.pop(RUN + "demo")
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace(
        "window.sent.push(cmd);",
        """if (cmd==="agent_send"&&args.req.steer_turn){
            window.changes=(window.changes||[]).concat(args.req);
            if(window.lose)throw Error("STEER_UNCONFIRMED");
            return;
        }
        window.sent.push(cmd);""")
    with browser.new_context(locale=lang, viewport={"width": width, "height": 860},
                             service_workers="block") as ctx:
        ctx.set_default_timeout(12000)
        ctx.route("**/*", route)
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        field = page.locator("[data-boss-composer]:visible").first
        if prefer:
            field.wait_for()
            page.keyboard.press("Control+,")
            page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
            mobile=page.locator(".settings-mobile-page:visible")
            if mobile.count():
                mobile.select_option("conversation")
            else:
                page.locator(".settings-page-links:visible").get_by_text(
                    "会話と入力" if lang=="ja" else "Chat and input",exact=True).first.click()
            pref=page.get_by_test_id("setting-followUpBehavior")
            expect(pref).to_have_value("queue")
            pref.select_option("steer")
            page.wait_for_function("JSON.parse(localStorage['unicrew.settings.v2']).followUpBehavior==='steer'")
            page.keyboard.press("Escape")
            page.reload()
        field.fill("QA1")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        session = page.evaluate("calls.find(x=>x.cmd==='agent_send').id")
        btn = page.get_by_role("button", name="いま追加" if lang == "ja" else "Add now", exact=True)
        expect(btn).to_have_count(0)
        page.evaluate("v=>window.lose=v", lost)
        page.evaluate("emitAgent", dict(kind="steer_ready", session_id=session, turn="turn-qa"))
        if prefer:
            expect(page.locator('[data-other-follow="queue"]')).to_be_disabled()
        else:
            expect(btn).to_be_disabled()
        field.fill("Additional QA")
        expect(btn).to_be_enabled()
        if prefer:
            queue=page.locator('[data-other-follow="queue"]')
            expect(queue).to_be_visible()
            field.press("Enter")
            if field.input_value():
                field.press("Control+Enter")
        else:
            expect(page.locator('[data-other-follow="steer"]')).to_be_visible()
            btn.click()
        if lost:
            restore = page.locator('[role="status"]').get_by_role("button", name="入力欄に戻す" if lang == "ja" else "Restore draft", exact=True)
            expect(restore).to_be_visible()
            restore.click()
            expect(field).to_have_value("Additional QA")
            field.fill("")
        else:
            expect(page.get_by_text("送信済み" if lang == "ja" else "Sent to the active session",
                                    exact=False).first).to_be_visible()
        page.evaluate("emitAgent", dict(kind="assistant_text", session_id=session, text="QA2 [[完了]]"))
        page.evaluate("emitAgent", dict(kind="result", session_id=session, subtype="success"))
        expect(btn).to_have_count(0)
        page.wait_for_function("k=>JSON.parse(localStorage[k]||'{}').busy===false", arg=RUN+"demo")
        saved = page.evaluate("k=>localStorage[k]", RUN+"demo")
        assert "steerTurn" not in saved and "turn-qa" not in saved
        assert not json.loads(saved).get("pending")
        assert page.evaluate("changes") == [dict(session_id=session, steer_turn="turn-qa",
                                                   text="【利用者から】\nAdditional QA")]
        assert page.evaluate("sent.filter(c=>c==='agent_send').length") == 1
        assert not errors, errors
        print(lang, width, "unknown" if lost else "accepted", "preferred" if prefer else "explicit", "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                for uncertain in (False, True):
                    verify(browser, language, size, uncertain)
                verify(browser, language, size, False, True)
        browser.close()
