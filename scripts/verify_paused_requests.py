"""停止と再起動のあと、手で選んだ未送信の文だけが AI に届くことを確認する。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, stop):
    data, _ = seed(lang, None)
    errors = []
    with browser.new_context(locale=lang,viewport={"width":width,"height":870},service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        field = page.locator("[data-boss-composer]:visible").first
        requests = page.locator("[data-paused-requests]:visible").first
        key = RUN+"demo"

        def send(text):
            field.fill(text)
            field.press("Enter")
            if field.input_value():
                field.press("Control+Enter")
            expect(field).to_have_value("")

        def count(n):
            page.wait_for_function("n => window.calls.filter(v=>v.cmd==='agent_send').length===n",arg=n)
            return page.evaluate("window.calls.filter(v=>v.cmd==='agent_send').at(-1)")

        def reply(target):
            page.evaluate("emitAgent",dict(kind="assistant_text",session_id=target,text="Completed"))
            page.evaluate("emitAgent",dict(kind="result",session_id=target,subtype="success",cost_usd=None,usage=None))
            page.wait_for_function("k=>!JSON.parse(localStorage[k]).busy",arg=key)

        send("Running job")
        count(1)
        send("First held message")
        send("Second held message")
        page.wait_for_function("k=>JSON.parse(localStorage[k]).pending?.length===2",arg=key)
        if stop:
            page.locator("[data-stop]:visible").first.click()
            page.wait_for_function("k=>JSON.parse(localStorage[k]).pausedRequests?.length===2",arg=key)
            assert page.evaluate("sent.filter(x=>x==='agent_send').length===1")
        page.reload()
        field.wait_for()
        requests.locator("summary").click()
        expect(requests.locator("[data-resume-request]")).to_have_count(2)
        assert not page.evaluate("sent.includes('agent_send')")
        send("Unrelated job")
        first = count(1)
        assert "Unrelated job" in first["text"] and "held message" not in first["text"]
        reply(first["id"])
        field.fill("Keep this draft")
        requests.locator("[data-resume-request]").last.click()
        second = count(2)
        assert "Second held message" in second["text"] and "First held message" not in second["text"]
        expect(field).to_have_value("Keep this draft")
        reply(second["id"])
        expect(requests.locator("[data-remove-request]")).to_have_count(1)
        page.evaluate("window.rejectChange=true")
        requests.locator("[data-remove-request]").click()
        page.wait_for_function("window.dialogs>=1")
        expect(requests.locator("[data-remove-request]")).to_have_count(1)
        page.evaluate("window.rejectChange=false")
        requests.locator("[data-remove-request]").click()
        page.wait_for_function("k=>!JSON.parse(localStorage[k]).pausedRequests?.length",arg=key)
        assert page.evaluate("sent.filter(x=>x==='agent_send').length===2")
        page.reload()
        field.wait_for()
        expect(requests).not_to_be_visible()
        assert not page.evaluate("sent.includes('agent_send')")
        assert not errors, errors
        print(lang,width,"stop" if stop else "reload","paused OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                for stop_first in (True,False):
                    verify(browser,language,viewport,stop_first)
        browser.close()
