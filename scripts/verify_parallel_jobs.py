"""返事待ちの間に別の仕事を受ける流れを、配布用の画面で確かめる（会話の道具は既定のオフ）。

- A を待つ間の B：取りまとめ役が道具を使ったあとの最後の返事に [[新規]] と [[依頼]] を書くと、B の担当が起動する（A の担当は止めない）
- 止めて置いた仕事への付け替え：その返事の [[依頼]] は送らず、送っていないことを添えた次の番が自動で来る
- 曖昧な指示：取りまとめ役が [[質問]] で確かめ、利用者が答えると、答えの番の [[新規]] と [[依頼]] で担当が起動する
通信と実アプリへの操作は行わない（CLI の出来事は画面の中で模擬する）。
"""
import json
from urllib.parse import quote as urlquote

from verify_chat_recovery import BRIDGE, RUN, URL, VERSION, expect, route, sync_playwright


def seed(lang):
    team = [dict(id="claude", provider="claude", lead=True, model="sonnet", manual="", deptId=None),
            dict(id="w1", provider="codex", lead=False, model="gpt-5", manual="", deptId=None, assignment=dict(provider="codex", number=1)),
            dict(id="w2", provider="codex", lead=False, model="gpt-5", manual="", deptId=None, assignment=dict(provider="codex", number=2)),
            dict(id="w3", provider="codex", lead=False, model="gpt-5", manual="", deptId=None, assignment=dict(provider="codex", number=3))]
    office = dict(id="demo", name="First", workspace="D:/fixture", staff=team, theme="day", departments=[], createdAt=1, updatedAt=1, tagline="")
    project = dict(id="folder:d:/fixture", workspace=office["workspace"], conversations=[office])
    return {"unicrew.locale": lang, "unicrew.walkthroughDone": "v1", "unicrew.lastSeenVersion": VERSION,
            "unicrew.projects.active.v1": json.dumps("demo"), "unicrew.offices.v1": json.dumps([office]),
            "unicrew.projects.v1": json.dumps([project]), "unicrew.settings.v2": json.dumps({"authMode": "subscription"})}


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
        field = page.locator("[data-boss-composer]:visible").first
        key = RUN + "demo"

        def send(text):
            field.fill(text)
            field.press("Enter")
            if field.input_value():
                field.press("Control+Enter")
            expect(field).to_have_value("")

        def run():
            return page.evaluate("k => JSON.parse(localStorage[k] ?? 'null')", key)

        def wait_state(cond):
            """保存された会話の状態が条件を満たすまで待つ（保存は少し遅れて届く）"""
            page.wait_for_function("([k,c]) => { const r = JSON.parse(localStorage[k] ?? 'null'); return !!r && new Function('r', 'return ' + c)(r); }", arg=[key, cond])
            return run()

        def delivered(part):
            """本文を含む起動・送信の数（担当へ届いた依頼の数）"""
            return page.evaluate("p => calls.filter(c => (c.cmd==='agent_send'||c.cmd==='agent_start') && (c.text??'').includes(p)).length", part)

        def wire_of(part):
            return page.evaluate("p => calls.find(c => (c.cmd==='agent_send'||c.cmd==='agent_start') && (c.text??'').includes(p))?.id", part)

        def to_lead_count():
            return page.evaluate("id => calls.filter(c => c.cmd==='agent_send' && c.id===id).length", lead)

        def last_to_lead():
            return page.evaluate("id => calls.filter(c => c.cmd==='agent_send' && c.id===id).at(-1)?.text ?? ''", lead)

        def say(session, parts):
            n = 0
            for p in parts:
                if isinstance(p, str):
                    page.evaluate("emitAgent", dict(kind="assistant_text", session_id=session, text=p))
                else:
                    n += 1
                    tid = f"tool-{session}-{n}-{p}"
                    page.evaluate("emitAgent", dict(kind="tool_use", session_id=session, tool_use_id=tid, tool_name=p, tool_input={}))
                    page.evaluate("emitAgent", dict(kind="tool_result", session_id=session, tool_use_id=tid, is_error=False, content="ok"))
            page.evaluate("emitAgent", dict(kind="result", session_id=session, subtype="success", cost_usd=None, usage=None))

        def wait_lead_sends(n):
            page.wait_for_function("([id,n]) => calls.filter(c => c.cmd==='agent_send' && c.id===id).length >= n", arg=[lead, n])

        # 仕事A：取りまとめ役が担当1に頼む
        send("Job A: write three headlines")
        page.wait_for_function("calls.some(c => c.cmd==='agent_send')")
        lead = page.evaluate("calls.find(c => c.cmd==='agent_send').id")
        say(lead, [ask(address("w1", 1), "HEADLINE_TASK_A")])
        page.wait_for_function("() => calls.some(c => (c.text??'').includes('HEADLINE_TASK_A'))")
        assert delivered("HEADLINE_TASK_A") == 1

        # 1) A を待つ間の B：道具のあとの最後の返事の [[新規]] と [[依頼]] で担当2が起動する
        before = to_lead_count()
        send("Job B: fix the contact form copy")
        wait_lead_sends(before + 1)
        sent = last_to_lead()
        assert "[[新規]]" in sent and "[[対象:番号]]" in sent, sent[:400]
        assert "道具で担当に頼む・頼み直す・止めることはできません" in sent, sent[:600]
        say(lead, ["Checking.", "Read", "[[新規]]\n" + ask(address("w2", 2), "CONTACT_TASK_B")])
        page.wait_for_function("() => calls.some(c => (c.text??'').includes('CONTACT_TASK_B'))")
        assert delivered("CONTACT_TASK_B") == 1
        state = wait_state("(r.jobs ?? []).length === 1 && r.awaiting.includes('w1') && r.awaiting.includes('w2')")
        assert not page.evaluate("calls.some(c => c.cmd==='agent_stop')")

        # 2) 止めて置いた仕事 A へ付け替え：その返事の [[依頼]] は送らず、知らせを添えた次の番が自動で来る
        state = wait_state("(r.jobs ?? []).some(j => (j.title ?? '').includes('Job A'))")
        job_a = next(j for j in state["jobs"] if "Job A" in (j.get("title") or ""))
        before = to_lead_count()
        send("Also translate the headlines")
        wait_lead_sends(before + 1)
        # 候補の番号は、取りまとめ役へ送った一覧（「1. 「題」」の形）から読む
        listed = [line for line in last_to_lead().splitlines() if "Job A" in line and "「" in line]
        assert listed, last_to_lead()[:600]
        n = int(listed[0].split(".")[0].strip())
        before = to_lead_count()
        say(lead, [f"[[対象:{n}]]\n" + ask(address("w3", 3), "TRANSLATE_TASK")])
        wait_lead_sends(before + 1)
        assert "[[依頼]] は送っていません" in last_to_lead(), last_to_lead()[:400]
        wait_state("r.jobId === " + json.dumps(job_a["id"]))
        assert delivered("TRANSLATE_TASK") == 0
        assert not page.evaluate("calls.some(c => c.cmd==='agent_stop')")
        # 付け替えの知らせを受けた番を終える（取りまとめ役は A の担当の報告を待つ）
        say(lead, ["Noted. I will delegate after the headlines arrive."])
        wait_state("r.staff.claude?.status !== 'working'")

        # 3) 曖昧な指示：[[質問]] で確かめ、答えの番の [[新規]] と [[依頼]] で担当3が起動する
        before = to_lead_count()
        send("Fix that one")
        wait_lead_sends(before + 1)
        say(lead, ["[[質問]]\nWhich job?\n理由: two jobs are open\n1. Headlines\n2. A new job\n[[/質問]]"])
        wait_state("r.log.some(m => m.kind==='question' && !m.answered)")
        assert delivered("FOOTER_TASK_C") == 0
        before = to_lead_count()
        send("A new job: fix the footer")
        wait_lead_sends(before + 1)
        assert "Fix that one" not in last_to_lead() or "A new job: fix the footer" in last_to_lead()
        say(lead, ["[[新規]]\n" + ask(address("w3", 3), "FOOTER_TASK_C")])
        page.wait_for_function("() => calls.some(c => (c.text??'').includes('FOOTER_TASK_C'))")
        assert delivered("FOOTER_TASK_C") == 1

        assert not errors, errors
        page.close()


with sync_playwright() as p:
    browser = p.chromium.launch()
    try:
        for lang in ["ja", "en"]:
            verify(browser, lang)
            print("合格", lang, flush=True)
    finally:
        browser.close()
