"""長い会話の移動と、画面にだけ出す作業の情報を日英・大小の画面で検査する。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width):
    data, run = seed(lang, None)
    errors = []
    key = RUN+"demo"
    run["log"]=[]
    for i in range(12):
        run["log"].extend([dict(id=f"q{i}",kind="boss",staffId=None,text=f"Task {i}",instruction=True,at=i*10+1),
                           dict(id=f"r{i}",kind="lead",staffId="claude",text="Completed\n\n"+"Checked. "*24,at=i*10+2)])
    data[key]=json.dumps(run)
    with browser.new_context(locale=lang,viewport={"width":width,"height":870},service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)))
        page=ctx.new_page()
        page.on("pageerror",lambda err:errors.append(str(err)))
        page.goto(URL)
        previous=page.locator("[data-request-prev]:visible").first
        after=page.locator("[data-request-next]:visible").first
        log=page.locator("[data-chat-log]:visible").first
        cursor=log.locator("[data-current-request]")
        previous.wait_for()
        for i in reversed(range(12)):
            previous.click()
            expect(cursor).to_have_text(f"Task {i}")
            assert cursor.evaluate("e=>{const a=e.getBoundingClientRect(), b=e.closest('[data-chat-log]').getBoundingClientRect();return a.top>=b.top-1 && a.top<b.bottom}")
        expect(previous).to_be_disabled()
        for i in range(1,4):
            after.click()
            expect(cursor).to_have_text(f"Task {i}")
        page.locator("[data-latest]:visible").first.click()
        expect(cursor).to_have_count(0)
        expect(log).to_be_visible()
        field=page.locator("[data-boss-composer]:visible").first
        field.fill("Check the first report")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        target=page.evaluate("calls.find(x=>x.cmd==='agent_send').id")

        def emit(kind,**kwargs):
            page.evaluate("emitAgent",dict(kind=kind,session_id=target,**kwargs))

        emit("assistant_text",text="First I will check the report")
        emit("tool_use",tool_use_id="read1",tool_name="Read",tool_input={"file_path":"qa.md"})
        emit("tool_result",tool_use_id="read1",is_error=True,content="ENOENT: missing qa-report-a")
        emit("assistant_text",text="password=QA_SENSITIVE")
        emit("tool_use",tool_use_id="read2",tool_name="Read",tool_input={"file_path":"qa2.md"})
        emit("tool_result",tool_use_id="read2",is_error=True,content="hidden qa-report-b\npassword=QA_SENSITIVE")
        emit("assistant_text",text="This is the final answer")
        emit("result",subtype="success",cost_usd=None,usage=None)
        details=log.locator("[data-failed-actions]").last
        notes=log.locator("[data-work-notes]").last
        expect(notes.locator("ol")).not_to_be_visible()
        expect(details.locator("ol")).not_to_be_visible()
        details.locator("summary").click()
        expect(details.locator("ol")).to_contain_text("missing qa-report-a")
        notes.locator("summary").click()
        expect(notes.locator("li")).to_have_text("First I will check the report")
        assert not page.evaluate("document.body.innerText.includes('QA_SENSITIVE') || document.body.innerText.includes('hidden qa-report-b')")
        page.wait_for_function("k=>JSON.parse(localStorage[k]).log.at(-1).text==='This is the final answer'",arg=key)
        assert page.evaluate("!JSON.stringify([localStorage,sessionStorage]).match(/QA_SENSITIVE|qa-report-[ab]/)")
        page.reload()
        notes.locator("summary").click()
        expect(notes.locator("li")).to_have_text("First I will check the report")
        details.locator("summary").click()
        expect(details.locator("ol")).to_contain_text("ENOENT")
        expect(details).not_to_contain_text("missing qa-report-a")
        assert not page.evaluate("sent.includes('agent_send')")
        assert not errors,errors
        print(lang,width,"15 jumps, notes, errors, reload OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for viewport in (1360,420):
                verify(browser,language,viewport)
        browser.close()
