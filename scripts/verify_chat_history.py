"""会話を引き継ぐ範囲と、送信前の下書き・取り消しを実画面で検証する。"""
import json
from playwright.sync_api import expect, sync_playwright
from verify_chat_recovery import BRIDGE, REPLY, RUN, URL, route, seed


def verify(browser, lang, width, direct):
    data, main = seed(lang, None)
    main["log"][0]["instruction"] = True
    main["log"].insert(1, dict(id="private", kind="boss", text="パスワード=QA_ONLY",
                               staffId=None, instruction=True, at=1))
    main["threads"]["codex"].insert(0, dict(id="dm", role="direct", text="My question", at=1))
    # 日本語、改行、引用符を含む長文。主担当と分担先で独立した会話にする。
    for i in range(34):
        body = str(i) + '\n"記録"' + "あ" * 800
        main["log"].insert(-1, dict(id="a" + str(i), kind="lead", staffId="claude",
                                    text="Main entry " + body, at=i+10))
        main["threads"]["codex"].insert(-1, dict(id="b" + str(i), role="out",
                                                 text="Member entry " + body, at=i+10))
    data[RUN + "demo"] = json.dumps(main)
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840},
                             service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))
        ctx.set_default_timeout(15000)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if direct:
            if not page.locator("aside:visible .crew-agent-row").count():
                page.keyboard.press("Control+b")
            page.locator("aside:visible").get_by_text("Codex", exact=True).first.click()
        button = page.locator("[data-provider-trigger]:visible").first
        entry = page.locator("[data-chat-composer]:visible textarea").first
        target = "claude" if direct else "codex"
        dialog = page.locator("[data-provider-list]:visible").first
        for cancel in (True, False):
            page.evaluate("v=>window.rejectChange=v", cancel)
            button.click()
            choice = dialog.locator("[data-history-select]")
            expect(choice).not_to_be_checked()
            choice.check()
            dialog.locator(f"[data-provider-id={target}]").click()
            draft = dialog.locator("[data-history-review] blockquote")
            expect(draft).to_contain_text("My question" if direct else "Old question")
            text = draft.inner_text()
            assert REPLY in text and "QA_ONLY" not in text
            size = len(json.dumps(text, ensure_ascii=False).encode("utf-8"))
            assert 60000 <= size <= 64000, size
            assert ("Member entry 33" if direct else "Main entry 33") in text
            assert ("Main entry " if direct else "Member entry ") not in text
            assert ("Old question" if direct else "My question") not in text
            assert dialog.evaluate("el=>el.scrollWidth <= el.clientWidth")
            dialog.locator("[data-history-add]").click()
            expect(dialog).to_have_count(0)
            page.wait_for_function("n=>window.dialogs===n", arg=1 if cancel else 2)
            if cancel:
                expect(entry).to_have_value("")
        expect(entry).to_have_value(text)
        assert page.evaluate("!window.sent.includes('agent_send')")
        # 確認後に本人が追記したときだけ、試験用の受け手へ1回だけ届く。
        follow = text + "\n\nCheck the most recent change"
        # 引用の後ろに続けて打っても、引用が短く切られない。
        entry.press("Control+End")
        entry.press_sequentially("Z")
        expect(entry).to_have_value(text + "Z")
        entry.fill(follow)
        expect(entry).to_have_value(follow)
        entry.press("Enter")
        if entry.input_value():
            entry.press("Control+Enter")
        page.wait_for_function("calls.some(c=>c.cmd==='agent_send')")
        outgoing = page.evaluate("calls.filter(c=>c.cmd==='agent_send').map(c=>c.text)")
        assert len(outgoing) == 1 and follow in outgoing[0]
        assert "QA_ONLY" not in outgoing[0]
        assert not errors, errors
        print(lang, width, "direct" if direct else "main", "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for w in (1360, 420):
                for member in (True, False):
                    verify(browser, language, w, member)
        browser.close()
