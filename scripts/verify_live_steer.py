"""実ビルドの追加操作を隔離したChromiumで確認する。CLIの代わりにIPCで時刻を測る。"""
import argparse
import json
from pathlib import Path

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def check(browser, locale, timing, path, before):
    data, _ = seed(locale, None)
    data.pop(RUN + "demo")
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", followUpBehavior="steer"))
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("window.sent.push(cmd);", """
        if (cmd==="agent_send" && window.sent.includes("agent_send")) {
          window.follows.push({req:args.req, elapsed:performance.now()-window.clicked});
          if (window.answer==="fail") throw new Error("STEER_UNCONFIRMED");
          if (window.answer==="hold") return new Promise(resolve=>window.release=resolve);
          return window.answer;
        }
        window.sent.push(cmd);""")
    with browser.new_context(locale=locale, viewport={"width": 1230, "height": 820},
                             service_workers="block") as context:
        context.route("**/*", route)
        context.add_init_script(bridge)
        page = context.new_page()
        page.set_default_timeout(9000)
        errors = []
        page.on("pageerror", lambda _: errors.append(True))
        page.goto(URL)
        field = page.locator("[data-boss-composer]:visible").first
        field.fill("作業を続けてください" if locale == "ja" else "Continue the task")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("sent.includes('agent_send')")
        wire = page.evaluate("calls.find(x=>x.cmd==='agent_send').id")
        page.evaluate("""answer=>{
          window.follows=[]; window.answer=answer;
          document.addEventListener('click',()=>window.clicked=performance.now(),true);
        }""", timing)
        page.evaluate("emitAgent", dict(kind="tool_use", session_id=wire, tool_use_id="qa-tool",
                                        tool_name="WebFetch" if timing == "next" else "Bash",
                                        tool_input={} if timing == "next" else dict(command="example-check")))
        add = page.get_by_role("button", name="いま追加" if locale == "ja" else "Add now", exact=True)
        after = page.locator('[data-other-follow="queue"]')
        expect(after).to_be_visible()
        draft = "結果は短くまとめてください" if locale == "ja" else "Keep the summary short"
        field.fill(draft)
        add.click()
        page.wait_for_function("follows.length===1")
        event = page.evaluate("follows[0]")
        req = dict(session_id=wire, text="【利用者から】\n" + draft)
        if before:
            assert "steer_tools" not in event["req"] and event["req"]["session_id"] == wire
            assert event["req"]["text"] == req["text"]
        else:
            assert event["req"] == dict(req, steer_tools=["qa-tool"], steer_wait=timing=="next")
        print("UI_METRIC", "before" if before else "after", locale, timing, round(event["elapsed"], 2))
        if timing == "hold":
            field.fill("順番を守る")
            expect(add).to_be_disabled()
            field.press("Enter")
            expect(field).to_have_value("順番を守る")
            assert page.evaluate("follows.length") == 1
            page.evaluate("release('now')")
            expect(add).to_be_enabled()
            after.click()
            expect(field).to_have_value("")
            assert page.evaluate("follows.length") == 1
        elif timing == "fail":
            restore = page.locator('[role="status"]').get_by_role(
                "button", name="入力欄に戻す" if locale == "ja" else "Restore draft", exact=True)
            restore.click()
            expect(field).to_have_value(draft)
            page.evaluate("window.answer='next'")
            field.fill(draft + " 2")
            add.click()
            page.wait_for_function("follows.length===2")
        else:
            label = ("送信済み" if locale == "ja" else "Sent to the active session") if before else (
                ("優先して送信" if locale == "ja" else "Sent with priority") if timing == "now" else
                ("道具の終了後" if locale == "ja" else "after the tools finish"))
            expect(page.get_by_text(label, exact=False).first).to_be_visible()
            if path:
                page.screenshot(path=path / f"{'before' if before else 'after'}-{locale}-{timing}.png")
        page.evaluate("emitAgent", dict(kind="tool_result", session_id=wire, tool_use_id="qa-tool",
                                        content="ok", is_error=False))
        expect(add).to_have_count(0)
        assert not errors


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--before", action="store_true")
    args.add_argument("--out", type=Path)
    opts = args.parse_args()
    if opts.out:
        opts.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for mode in (["now"] if opts.before else ["now", "next", "hold", "fail"]):
                check(browser, lang, mode, opts.out, opts.before)
        browser.close()
    print("UI_OK")
