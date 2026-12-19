"""入力に見立てた無効な試験文字列だけを使い、会話に残さず専用欄で受け渡せるかを検査する。"""
from playwright.sync_api import expect
from verify_workspace_tools import OUT, sync_playwright, verify

COMMANDS = """
        case "add_private_entry":
          if (args.target!=="openai_api" || args.key!=="local-only-placeholder") throw Error("wrong destination");
          window.deliveries++;
          return window.outcome !== "failed";
"""


def trial(outcome):
    def exercise(page, use):
        page.evaluate("v=>{ window.deliveries=0; window.outcome=v; }", outcome)
        args = dict(purpose="openai_api")
        use("request_secret", dict(args, value="not-allowed"), False, False)
        page.evaluate("""args=>emitAgent({kind:"conversation_tool",
           session_id:calls.find(v=>v.cmd==="agent_send").id, action:"request_secret", request_id:"2",
           arguments:args, expires_at:Date.now()+90000})""", args)
        dialog = page.locator('[data-tool-review="request_secret"]')
        expect(dialog).to_be_visible()
        assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+1 && e.querySelector('button')===document.activeElement")
        field = dialog.locator('input[type="password"]')
        button = dialog.locator('[data-approve-tool]')
        expect(button).to_be_disabled()
        field.fill("local-only-placeholder")
        field.press("Enter")
        assert page.evaluate("deliveries") == 0
        if outcome == "cancel":
            page.keyboard.press("Escape")
        else:
            button.click()
            if outcome == "failed":
                expect(dialog.locator('[role="alert"]')).to_be_visible()
                expect(field).to_have_value("")
                expect(button).to_be_disabled()
                page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        page.wait_for_function("answers.length===2")
        assert page.evaluate("answers[1].ok") is (outcome == "ok")
        assert page.evaluate("deliveries") == (0 if outcome == "cancel" else 1)
        use("request_secret", args, False, False)
        if outcome=="ok":
            use.approved("request_secret")
        elif outcome=="cancel":
            use.cancelled("request_secret")
        assert "local-only-placeholder" not in page.evaluate("JSON.stringify([answers,calls,sent,localStorage,sessionStorage])")
    return exercise


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                for state in ("ok", "cancel", "failed"):
                    verify(browser, lang, width, trial(state), COMMANDS, settings={"privateTools": True})
        browser.close()
