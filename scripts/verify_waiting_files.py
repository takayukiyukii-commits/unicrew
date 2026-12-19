"""作業中の添付の順番、再読み込みでの破棄、取り消し、質問への回答を実画面で検査する。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, scenario):
    data, _ = seed(lang, None)
    errors = []
    with browser.new_context(locale=lang, viewport={"width":width,"height":870}, service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        field = page.locator("[data-boss-composer]:visible").first
        marker = page.locator("[data-file-wait]:visible").first
        key = RUN+"demo"
        calls = "calls.filter(x=>x.cmd==='agent_send')"

        def send(text):
            field.fill(text)
            field.press("Enter")
            if field.input_value():
                field.press("Control+Enter")
            expect(field).to_have_value("")

        def count(n):
            page.wait_for_function("n=>"+calls+".length===n",arg=n)
            return page.evaluate(calls+".at(-1)")

        def reply(call, text="Completed"):
            target = call["id"]
            page.evaluate("emitAgent",dict(kind="assistant_text",session_id=target,text=text))
            page.evaluate("emitAgent",dict(kind="result",session_id=target,subtype="success",cost_usd=None,usage=None))

        def attach(text,queue):
            page.locator("[data-attach]:visible").first.click()
            dialog = page.locator("dialog[open]:has([data-attach-submit])")
            expect(dialog.locator("[data-attach-queue]")).to_have_count(int(queue))
            dialog.locator("textarea").fill(text)
            dialog.locator("input[type=file]").set_input_files({"name":"qa-proof.md","mimeType":"text/markdown","buffer":b"QA_FILE_ONLY"})
            dialog.locator("[data-attach-submit]").click()
            expect(dialog).not_to_be_visible()

        send("Running job")
        start = count(1)
        if scenario == "answer":
            reply(start,"[[質問]]どの資料ですか？[[/質問]]")
            page.wait_for_function("k=>JSON.parse(localStorage[k]).log.some(m=>m.kind==='question')",arg=key)
            attach("Here is the report",False)
            sent = count(2)
            assert "Here is the report" in sent["text"] and "QA_FILE_ONLY" in sent["text"]
            reply(sent)
        else:
            if scenario == "order":
                send("Earlier message")
            attach("Inspect the report",True)
            expect(marker).to_have_attribute("data-file-wait","queued")
            expect(marker).to_contain_text("Inspect the report")
            assert page.evaluate(calls+".length") == 1
            assert page.evaluate("!JSON.stringify([localStorage,sessionStorage]).match(/QA_FILE_ONLY|qa-proof/)")
            if scenario == "order":
                send("Later message")
                page.wait_for_function("k=>JSON.parse(localStorage[k]).pending?.length===2",arg=key)
                reply(start)
                earlier = count(2)
                assert "Earlier message" in earlier["text"] and "Later message" not in earlier["text"]
                reply(earlier)
                files = count(3)
                assert "Inspect the report" in files["text"] and "QA_FILE_ONLY" in files["text"]
                assert "Later message" not in files["text"]
                reply(files)
                later = count(4)
                assert "Later message" in later["text"] and "Earlier message" not in later["text"]
                reply(later)
                assert page.evaluate(calls+".filter(x=>x.text.includes('QA_FILE_ONLY')).length") == 1
            elif scenario == "cancel":
                field.fill("Keep my draft")
                marker.locator("[data-file-cancel]").click()
                expect(field).to_have_value("Keep my draft")
                reply(start)
                page.wait_for_function("k=>!JSON.parse(localStorage[k]).busy",arg=key)
                assert page.evaluate(calls+".length") == 1
            else:
                page.reload()
                expect(marker).to_have_attribute("data-file-wait","reselect")
                assert not page.evaluate("sent.includes('agent_send')")
                send("Another task")
                ordinary = count(1)
                assert "Inspect the report" not in ordinary["text"] and "QA_FILE_ONLY" not in ordinary["text"]
                reply(ordinary)
                marker.locator("[data-file-restore]").click()
                expect(field).to_have_value("Inspect the report")
                assert page.evaluate(calls+".length") == 1
        expect(marker).not_to_be_visible()
        page.wait_for_function("k=>!JSON.parse(localStorage[k]).busy",arg=key)
        assert page.evaluate("!JSON.stringify([localStorage,sessionStorage]).match(/QA_FILE_ONLY|qa-proof/)")
        assert not errors, errors
        print(lang,width,scenario,"OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                for action in ("order","cancel","reload","answer"):
                    verify(browser,language,viewport,action)
        browser.close()
