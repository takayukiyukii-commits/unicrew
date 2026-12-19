"""処理中の最初の報告と最後の報告を区別し、番号を保存しないことを実画面で確かめる。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width, interrupted):
    data, _ = seed(lang, None)
    with browser.new_context(locale=lang, viewport={"width": width, "height": 852},
                             service_workers="block") as ctx:
        ctx.set_default_timeout(12000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(URL)
        field = page.locator("[data-boss-composer]:visible").first
        field.fill("QA")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        session = page.evaluate("calls.find(x=>x.cmd==='agent_send').id")
        read = "()=>JSON.parse(localStorage['" + RUN + "demo'])"

        def emit(kind, **kwargs):
            page.evaluate("emitAgent", dict(kind=kind, session_id=session, **kwargs))

        # 実際のCLIでは、開始→最初の返事→一覧が空に→最後の返事、の順になる。
        row = page.locator("[data-provider-work]:visible").first
        jobs = [dict(id="QA_transient_id", run="transient_run", ambient=False, command=True)]
        emit("provider_tasks", tasks=jobs)
        emit("assistant_text", text="QA_FIRST [[完了]]")
        emit("result", subtype="success", usage={"input_tokens": 17, "output_tokens": 8})
        expect(row).to_contain_text("1")
        expect(row).to_contain_text("裏で" if lang == "ja" else "background")
        assert not row.evaluate("el => el.scrollWidth > el.clientWidth+1")
        page.wait_for_function("()=>(" + read + ")().log.some(row=>row.text?.includes('QA_FIRST'))")
        saved = page.evaluate(read)
        assert saved["busy"] and saved["staff"]["claude"]["status"] == "working"
        assert "transient" not in json.dumps(saved)
        assert sum("QA_FIRST" in m.get("text", "") for m in saved["log"]) == 1
        if interrupted:
            emit("error", message="BACKGROUND_DISCONNECTED")
        else:
            emit("provider_tasks", tasks=[])
            expect(row).to_have_count(0)
            assert page.evaluate(read)["busy"]
            emit("assistant_text", text="QA_FINAL [[完了]]")
            emit("result", subtype="success", usage={"input_tokens": 6, "output_tokens": 5})
        expect(row).to_have_count(0)
        page.wait_for_function("()=>(" + read + ")().busy===false")
        end = page.evaluate(read)
        if interrupted:
            assert end["staff"]["claude"]["status"] == "idle"
            assert any(("接続が切れ" if lang == "ja" else "connection closed") in m.get("text", "")
                       for m in end["log"])
        else:
            assert end["staff"]["claude"]["status"] == "done"
            assert sum("QA_FINAL" in m.get("text", "") for m in end["log"]) == 1
            assert end["usage"]["inputTokens"] == 23 and end["usage"]["outputTokens"] == 13
        assert page.evaluate("calls.filter(x=>x.cmd==='agent_send').length") == 1
        assert not errors, errors
        print(lang, width, "disconnect" if interrupted else "finished", "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                for loss in (False, True):
                    verify(browser, language, size, loss)
        browser.close()
