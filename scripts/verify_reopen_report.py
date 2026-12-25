"""並行受付オフの会話を開き直したとき、担当の報告がどう見えるかを配布用の画面で確かめる（経路 D）。

- 取りまとめ役が担当2人に頼み、1人目だけが報告した状態で開き直す（AI はもういない）
- 1人目の報告は担当との会話に残って本人が読める。開き直しの知らせが出る
- 開き直したあと、どの AI にも自動では送らない（取りまとめ役・担当とも）
- 次の指示は新しい仕事として取りまとめ役へ届き、前の仕事の報告を新しい仕事の報告として混ぜない
通信と実アプリへの操作は行わない（CLI の出来事は画面の中で模擬する）。
"""
import json
import sys
from pathlib import Path
from urllib.parse import quote as urlquote

from verify_chat_recovery import BRIDGE, RUN, URL, VERSION, expect, route, sync_playwright

REPORT = "REPORT_FROM_W1_QA"
MESSAGES = Path(__file__).resolve().parent.parent / "lib" / "messages"


def restart_notices(lang):
    chat = json.loads((MESSAGES / lang / "chat.json").read_text(encoding="utf-8"))
    return {chat["engine.restarted"], chat["engine.restartedFresh"]}, chat["crew.threadOf"]


def seed(lang):
    team = [dict(id="claude", provider="claude", lead=True, model="sonnet", manual="", deptId=None),
            dict(id="w1", provider="codex", lead=False, model="gpt-5", manual="", deptId=None, assignment=dict(provider="codex", number=1)),
            dict(id="w2", provider="codex", lead=False, model="gpt-5", manual="", deptId=None, assignment=dict(provider="codex", number=2))]
    office = dict(id="demo", name="First", workspace="D:/fixture", staff=team, theme="day", departments=[], createdAt=1, updatedAt=1, tagline="")
    project = dict(id="folder:d:/fixture", workspace=office["workspace"], conversations=[office])
    return {"unicrew.locale": lang, "unicrew.walkthroughDone": "v1", "unicrew.lastSeenVersion": VERSION,
            "unicrew.projects.active.v1": json.dumps("demo"), "unicrew.offices.v1": json.dumps([office]),
            "unicrew.projects.v1": json.dumps([project]),
            "unicrew.settings.v2": json.dumps({"authMode": "subscription", "parallelJobs": False})}


def address(staff_id, n):
    return urlquote(staff_id, safe="") + "@codex." + str(n)


def ask(to, body):
    return f"[[依頼:{to}]]\n{body}\n[[/依頼]]"


def verify(browser, lang):
    errors = []
    with browser.new_context(locale=lang, viewport={"width": 1280, "height": 870}, service_workers="block") as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(seed(lang))))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        key = RUN + "demo"

        def field():
            return page.locator("[data-boss-composer]:visible").first

        def send(text):
            f = field()
            f.fill(text)
            f.press("Enter")
            if f.input_value():
                f.press("Control+Enter")
            expect(f).to_have_value("")

        def run():
            return page.evaluate("k => JSON.parse(localStorage[k] ?? 'null')", key)

        def wait_state(cond):
            page.wait_for_function("([k,c]) => { const r = JSON.parse(localStorage[k] ?? 'null'); return !!r && new Function('r', 'return ' + c)(r); }", arg=[key, cond])
            return run()

        def calls():
            return page.evaluate("calls")

        def say(session, text):
            page.evaluate("emitAgent", dict(kind="assistant_text", session_id=session, text=text))
            page.evaluate("emitAgent", dict(kind="result", session_id=session, subtype="success", cost_usd=None, usage=None))

        # 仕事A：取りまとめ役が担当1・担当2に頼む
        send("Job A: draft and check the headlines")
        page.wait_for_function("calls.some(c => c.cmd==='agent_send')")
        lead = page.evaluate("calls.find(c => c.cmd==='agent_send').id")
        say(lead, ask(address("w1", 1), "TASK_W1") + "\n" + ask(address("w2", 2), "TASK_W2"))
        page.wait_for_function("() => calls.some(c => (c.text??'').includes('TASK_W1')) && calls.some(c => (c.text??'').includes('TASK_W2'))")
        w1 = page.evaluate("calls.find(c => (c.text??'').includes('TASK_W1')).id")
        state = wait_state("r.awaiting.includes('w1') && r.awaiting.includes('w2')")
        assert not state.get("jobs"), state.get("jobs")  # 並行受付オフ：仕事の一覧は作らない

        # 担当1だけが報告する（担当2は動いたまま）＝報告は取りまとめ役へ渡さずに持っている
        say(w1, REPORT + " three headlines ready")
        state = wait_state("r.staff.w1?.status === 'done' && r.staff.w2?.status === 'working' && r.reports.some(x => x.staffId === 'w1')")
        assert len(calls()) > 0

        # 開き直す（AI はもういない）
        page.reload()
        state = wait_state("r.busy === false")
        assert state["awaiting"] == [], state["awaiting"]
        page.wait_for_timeout(1500)
        # 開き直すと画面の記録（calls）は空から始まる＝ここにあるのは開き直したあとの呼び出しだけ
        after = calls()
        auto = [c for c in after if c["cmd"] in ("agent_send", "agent_start")]
        assert not auto, "開き直したあとに自動で送った: " + json.dumps(auto, ensure_ascii=False)[:400]

        # 担当1の報告は本人が読める（担当との会話に残る）
        assert any(REPORT in (m.get("text") or "") for m in (state.get("threads") or {}).get("w1", [])), \
            "担当1の会話に報告が残っていない"
        notices, thread_of = restart_notices(lang)
        notice = [m for m in state["log"] if m.get("kind") == "system" and m.get("text") in notices]
        assert len(notice) == 1, "開き直しの知らせが1つでない: " + json.dumps([m.get("text") for m in state["log"] if m.get("kind") == "system"], ensure_ascii=False)
        shown_notice = page.get_by_text(notice[0]["text"], exact=True)
        assert sum(1 for i in range(shown_notice.count()) if shown_notice.nth(i).is_visible()) == 1, "開き直しの知らせが画面に1つでない"
        log_before = len(state["log"])

        # 担当1の会話を画面で開くと、報告が読める（担当1への依頼 TASK_W1 が載った会話＝担当1の会話で、報告の文そのものが見えている）
        rows = page.locator(".crew-agent-row:visible")
        opened = False
        for i in range(rows.count()):
            rows.nth(i).click()
            thread = page.locator("section[aria-label]:visible").filter(has_text="TASK_W1")
            if not thread.count():
                continue
            label = thread.first.get_attribute("aria-label") or ""
            assert label != thread_of.replace("{name}", "").strip() and "TASK_W2" not in thread.first.inner_text(), label
            report = thread.first.get_by_text(REPORT, exact=False)
            opened = report.count() > 0 and report.first.is_visible()
            break
        assert opened, "担当1の会話を開いても報告が見えない: " + json.dumps(rows.all_inner_texts(), ensure_ascii=False)
        # 取りまとめ役の会話へ戻る
        rows.first.click()

        # 次の指示は新しい仕事として届き、前の報告を混ぜない
        send("Job B: write the footer copy")
        page.wait_for_function("() => calls.some(c => (c.cmd==='agent_send'||c.cmd==='agent_start') && (c.text??'').includes('Job B'))")
        to_lead = [c for c in calls() if (c.get("text") or "").find("Job B") >= 0]
        assert to_lead, "Job B が届いていない"
        assert all(REPORT not in (c.get("text") or "") for c in to_lead), "前の仕事の報告を新しい仕事に混ぜた"
        assert not any((c.get("text") or "").find("TASK_W") >= 0 for c in calls()), "前の依頼を送り直した"
        try:
            # 並行受付オフでは仕事の番号を持たない＝開き直しの知らせのあとに、本人の新しい指示が仕事の始まりとして残る
            state = wait_state("r.log.slice(" + str(log_before) + ").some(m => m.kind === 'boss' && (m.text ?? '').includes('Job B'))")
        except Exception:
            last = run()
            raise AssertionError("新しい仕事の始まりが記録に無い: " + json.dumps([(m.get("kind"), (m.get("text") or "")[:40]) for m in last["log"][-6:]], ensure_ascii=False))

        # 仕事B：取りまとめ役が返事をして終える。終えるまでのどの送り先にも前の報告を混ぜない
        lead_b = to_lead[-1]["id"]
        say(lead_b, "Footer copy is ready.\n[[完了]]")
        # 完了の合図で仕事が終わる（合図の無い返事なら取りまとめ役は idle に戻るだけで、ここは通らない）
        state = wait_state("r.busy === false && r.staff.claude?.status === 'done' && r.log.some(m => (m.text ?? '').includes('Footer copy is ready'))")
        page.wait_for_timeout(1000)
        leaked = [c for c in calls() if REPORT in json.dumps(c, ensure_ascii=False)]
        assert not leaked, "前の仕事の報告をどこかへ送った: " + json.dumps(leaked, ensure_ascii=False)[:400]
        assert not any(REPORT in (m.get("text") or "") for m in state["log"][log_before:]), "前の報告を新しい仕事の記録に混ぜた"
        assert not any(r.get("staffId") == "w1" for r in state.get("reports") or []), "前の仕事の報告が新しい仕事の報告として残っている"
        assert not errors, errors
    return True


def main():
    langs = sys.argv[1:] or ["ja", "en"]
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for lang in langs:
                verify(browser, lang)
                print(f"OK reopen_report {lang}")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
