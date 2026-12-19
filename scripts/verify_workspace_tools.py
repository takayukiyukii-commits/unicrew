"""配布画面で本人が確認し、今回だけ AI に渡す操作を通す。AI・外部通信・ファイルには接続しない。"""
import json
import os

from verify_chat_recovery import BRIDGE, OUT, RUN, URL, expect, route, seed, sync_playwright

EXTRA = """
        case 'conversation_tool_answer':
          window.answers.push(args);
          return;
        case 'branch_current': return 'main';
        case 'agent_connected_models': return {version:'2.1.252', models:[{id:'live:opus',efforts:[]}]};
        case 'resource_snapshot': return {cpu_percent:7,memory_percent:55,free_bytes:2684354560,privatePath:'DO_NOT_SHARE'};
        case 'worktree_places': return [{main:true,current:true,branch:'main',head:'acbd09876543',path:'DO_NOT_SHARE'}];
"""


def evidence(action, lang, width, result):
    # 試験に渡した引数、会話の本文、画面の値は記録しない。
    if os.environ.get("UNICREW_VERIFY_ACTIONS") == "1":
        print("UC_ACTION", json.dumps([action, lang, width, result]), flush=True)


def verify(browser, lang, width, exercise=None, commands="", isolated_frame=False, settings=None, before=None, arrange=None,
           device_scale=1):
    data, main = seed(lang, None)
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", conversationTools=True,
                                                 workspaceTools=True, projectTools=True, questionTools=True, settingsTools=True, workflows=True))
    if settings:
        data["unicrew.settings.v2"] = json.dumps({**json.loads(data["unicrew.settings.v2"]), **settings})
    data[RUN + "other"] = json.dumps(dict(main, officeId="other", log=[
        dict(id="reply", kind="lead", staffId="claude", text="Only this excerpt", at=10),
        dict(id="no", kind="system", staffId=None, text="DO_NOT_SHARE", at=20),
        dict(id="private", kind="lead", staffId="claude", text="secret: DO_NOT_SHARE", at=30)]))
    if arrange:
        arrange(data)
    errors = []
    # sandbox="" の表示欄で serviceWorker を読むと例外になる。Playwright の置換をその試験だけ使わない。
    # 通信の行き先はすべて route のローカル配布物に限定する。
    with browser.new_context(locale=lang, viewport={"width": width, "height": 830}, device_scale_factor=device_scale,
                             service_workers="allow" if isolated_frame else "block") as ctx:
        ctx.route("**/*", route)
        ctx.set_default_timeout(15000)
        bridge = BRIDGE.replace("window.sent = [];", "window.sent = [];window.answers=[];")
        bridge = bridge.replace("switch (cmd) {", "switch(cmd) {" + commands + EXTRA)
        ctx.add_init_script(bridge.replace("DATA", json.dumps(data)))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        if before:
            before(page)
        field = page.locator("[data-boss-composer]:visible").first
        field.fill("Check selected conversations")
        field.press("Enter")
        if field.input_value():
            field.press("Control+Enter")
        page.wait_for_function("calls.some(v=>v.cmd==='agent_send')")
        session = page.evaluate("calls.find(v=>v.cmd==='agent_send').id")

        cancelled = set()

        def use(action, args, allow=True, review=True, file=None, pages=1, accepted=None, rating=None, remember=False):
            if (allow and review and accepted is not False and action not in cancelled
                    and action in os.environ.get("UNICREW_VERIFY_CANCEL", "").split(",")):
                # この検査は試験用の接続だけ。初回は取り消し、同じ依頼を改めて確認する。
                use(action, args, False, True, file, pages, rating=rating)
            number = page.evaluate("answers.length") + 1
            page.evaluate("v=>emitAgent({...v,expires_at:Date.now()+90000})",
                          dict(kind="conversation_tool", session_id=session, action=action,
                               request_id=str(number), arguments=args))
            for _ in range(pages if review else 0):
                dialog = page.locator(f'[data-tool-review="{action}"]')
                expect(dialog).to_be_visible()
                assert "DO_NOT_SHARE" not in dialog.inner_text()
                assert dialog.evaluate("el=>el.scrollWidth<=el.clientWidth+1 && el.querySelector('button')===document.activeElement")
                repeat = dialog.locator("[data-same-review]")
                if remember:
                    expect(repeat).not_to_be_checked()
                    repeat.check()
                if action not in ("worktree_list","worktree_status"):
                    expect(repeat).to_have_count(0)
                if rating:
                    expect(dialog.locator("[data-approve-tool]")).to_be_disabled()
                    dialog.locator("[data-feedback-rating]").select_option(rating)
                if file:
                    expect(dialog.locator("[data-approve-tool]")).to_be_disabled()
                    dialog.locator("input[type=file]").set_input_files(file)
                if action == "thread_send_attachments":
                    assert "Private column" in dialog.inner_text() and "document.md" in dialog.inner_text()
                if allow or _ + 1 < pages:
                    dialog.locator("[data-approve-tool]").click()
                else:
                    page.keyboard.press("Escape")
                if _ + 1 == pages:
                    expect(dialog).to_have_count(0)
            page.wait_for_function("n=>answers.length>=n", arg=number)
            result = page.evaluate("answers.at(-1)")
            assert result["ok"] is (allow if accepted is None else accepted) and result["requestId"] == str(number), (action, result)
            assert "DO_NOT_SHARE" not in result["message"]
            state = ("approved" if review else "accepted") if result["ok"] else ("cancelled" if review and not allow else "rejected")
            if state == "cancelled":
                cancelled.add(action)
            evidence(action, lang, width, state)
            return result["message"]

        use.approved = lambda action: evidence(action, lang, width, "approved")
        use.applied = lambda action: evidence(action, lang, width, "applied")
        use.cancelled = lambda action: evidence(action, lang, width, "cancelled")

        if exercise:
            exercise(page, use)
            assert not errors, errors
            print(lang, width, "OK", page.evaluate("answers.length"), flush=True)
            return
        use("thread_list", {}, False)
        prefs = json.loads(use("project_read", {"preferences": True}))
        assert "reviewColors" in prefs and "prWriting" not in prefs and "reviewAuto" not in prefs
        change = dict(changes=json.dumps({"reviewColors": "mono"}))
        use("project_update", change, False)
        use("project_update", change, False, False)
        use("project_read", {"preferences": True})
        use("project_update", change)
        assert json.loads(use("project_read", {"preferences": True}))["reviewColors"]["current"] == "mono"
        items = json.loads(use("thread_list", {}))["conversations"]
        other = next(i for i in items if i["title"] == "Second")["thread"]
        assert "Only this excerpt" in use("thread_read", {"thread": other})
        assert "Only this excerpt" in use("thread_search", {"query": "excerpt"})
        use("thread_group", {"threads": ["current", other], "topic": "QA"})
        use("thread_organize", {"thread": other, "placement": "pinned"})
        assert "main" in use("worktree_list", {})
        assert "main" in use("worktree_status", {})
        assert "55%" in use("environment_read", {"resources": True})
        colors = dict(name="River", lightCanvas="#ffffff", lightAccent="#236565",
                      darkCanvas="#112200", darkAccent="#ddddff", mode="dark")
        use("theme_read", {}, review=False)
        use("theme_set", colors, False)
        use("theme_set", colors, False, False)
        use("theme_read", {}, review=False)
        use("theme_set", colors)
        assert page.evaluate("JSON.parse(localStorage.getItem('unicrew.settings.v2')).colorThemes[0].name") == "River"
        assert page.evaluate("key=>localStorage.getItem(key)", RUN + "other") == data[RUN + "other"]
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth && calls.filter(v=>v.cmd==='agent_send').length===1")
        assert json.loads(use("thread_wait", dict(thread=other, seconds=0)))["status"] == "idle"
        dest = dict(thread=other, text="Review this attachment")
        use("thread_send", dest, False)
        upload = json.loads(use("attachment_prepare_upload", dict(name="draft.md", content="A draft")))["upload"]
        use("attachment_discard", dict(upload=upload), review=False)
        use("attachment_discard", dict(upload=upload), False, False)
        use("thread_send_attachments", dict(dest, uploads=[upload]), False, False)
        keep = use("attachment_prepare_upload", {}, file=dict(name="document.md", mimeType="text/markdown",
                                                              buffer=b"Private column"))
        assert "Private" not in keep and "document" not in keep
        request = dict(dest, uploads=[json.loads(keep)["upload"]])
        use("thread_send_attachments", request, False)
        assert page.evaluate("calls.filter(v=>v.cmd==='agent_send').length===1")
        use("thread_send_attachments", request)
        page.wait_for_function("calls.filter(v=>v.cmd==='agent_send').length===2")
        second = page.evaluate("calls.filter(v=>v.cmd==='agent_send')[1]")
        assert second["id"] != session and "Private column" in second["text"]
        use("thread_send_attachments", request, False, False)
        assert json.loads(use("thread_wait", dict(thread=other, seconds=0)))["status"] == "working"
        use("thread_interrupt", dict(thread=other), False)
        use("thread_interrupt", dict(thread=other))
        page.wait_for_function("id=>calls.some(v=>v.cmd==='agent_stop' && v.id===id)", arg=second["id"])
        assert page.evaluate("id=>!calls.some(v=>v.cmd==='agent_stop' && v.id===id)", session)
        assert page.evaluate("key=>!localStorage.getItem(key).includes('Private column')", RUN + "other")
        assert "live:opus" in use("thread_configure", dict(action="list"), pages=2)
        use("thread_configure", dict(action="set", model="live:opus"))
        model_banner = page.locator("[data-after-request]")
        expect(model_banner).to_be_visible()
        model_banner.locator("button").click()
        expect(model_banner).to_have_count(0)
        new_request = dict(title="Check A", text="Test the first part")
        use("thread_launch", new_request, False)
        requests = [new_request, dict(title="Check B", text="Check the second part", notify=True)]
        created = json.loads(use("create_threads", {"requests": json.dumps(requests)}))["threads"]
        assert len(created) == 2 and all(row["started"] for row in created)
        page.wait_for_function("calls.filter(v=>v.cmd==='agent_send').length===4")
        jobs = page.evaluate("calls.filter(v=>v.cmd==='agent_send').slice(-2)")
        assert jobs[0]["id"] != jobs[1]["id"]
        for item in requests:
            assert sum(item["text"] in job["text"] for job in jobs) == 1
        for job in jobs:
            reply = "[[質問]]\nWhich region?\n[[/質問]]" if requests[1]["text"] in job["text"] else "Done [[完了]]"
            page.evaluate("emitAgent", dict(kind="assistant_text", session_id=job["id"], text=reply))
            page.evaluate("emitAgent", dict(kind="result", session_id=job["id"], subtype="success"))
        assert json.loads(use("thread_wait", dict(thread=created[0]["thread"], seconds=2)))["status"] == "idle"
        asking = created[1]["thread"]
        assert json.loads(use("thread_wait", dict(thread=asking, seconds=2)))["status"] == "waiting"
        for allow in (False, True):
            question = json.loads(use("pending_request", dict(action="read", thread=asking)))
            assert "Which region?" in question["question"]
            answer = dict(action="answer", thread=asking, requestId=question["requestId"], answer="Kansai")
            use("pending_request", answer, allow)
            use("pending_request", answer, False, False)
        page.wait_for_function("calls.filter(v=>v.cmd==='agent_send').length===5")
        reply = page.evaluate("calls.filter(v=>v.cmd==='agent_send')[4]")
        assert "Kansai" in reply["text"] and reply["id"] != session
        page.evaluate("emitAgent", dict(kind="assistant_text", session_id=reply["id"], text="Done [[完了]]"))
        page.evaluate("emitAgent", dict(kind="result", session_id=reply["id"], subtype="success"))
        assert json.loads(use("thread_wait", dict(thread=asking, seconds=2)))["status"] == "idle"
        plan = dict(name="Read totals", task="Collect totals for fixture", frequency="once",
                    date="2050-01-08", hour=9, minute=15)
        use("schedule_task", plan, False)
        assert not json.loads(use("list_scheduled_tasks", {}))["tasks"]
        use("schedule_task", plan)
        saved = json.loads(use("list_scheduled_tasks", {}))["tasks"]
        assert saved[0]["frequency"] == "once" and "Collect totals" not in json.dumps(saved)
        use("delete_scheduled_task", {"schedule": saved[0]["schedule"]}, False)
        use("delete_scheduled_task", {"schedule": saved[0]["schedule"]}, False, False)
        fresh = json.loads(use("list_scheduled_tasks", {}))["tasks"]
        assert len(fresh)==1
        use("delete_scheduled_task", {"schedule": fresh[0]["schedule"]})
        assert not json.loads(use("list_scheduled_tasks", {}))["tasks"]
        spec = dict(version=1, title="Check steps", steps=[dict(kind="question", text="Which city?"),
                                                           dict(kind="task", text="Find parks")])
        use("workflow", {"action": "start", "spec": json.dumps(spec)})
        use("workflow", {"action": "read"})
        use("workflow", {"action": "answer", "answer": "Tokyo"})
        assert "Tokyo" not in use("workflow", {"action": "read"})
        use("workflow_stop", {}, False)
        use("workflow_stop", {}, False, False)
        use("workflow", {"action": "read"})
        use("workflow_stop", {})
        use("schedule_task", plan)
        item = json.loads(use("list_scheduled_tasks", {}))["tasks"][0]
        use("run_scheduled_task_now", {"schedule": item["schedule"]}, False)
        expect(page.locator("[data-after-request]")).to_have_count(0)
        for cancel in (True, False):
            item = json.loads(use("list_scheduled_tasks", {}))["tasks"][0]
            use("run_scheduled_task_now", {"schedule": item["schedule"]})
            banner = page.locator("[data-after-request]")
            expect(banner).to_be_visible()
            if cancel:
                banner.locator("button").click()
                expect(banner).to_have_count(0)
        assert page.evaluate("calls.filter(v=>v.cmd==='agent_send').length===5")
        page.evaluate("emitAgent", dict(kind="assistant_text", session_id=session, text="OK [[完了]]"))
        page.evaluate("emitAgent", dict(kind="result", session_id=session, subtype="success", cost_usd=None, usage=None))
        page.wait_for_function("calls.filter(v=>v.cmd==='agent_send').length>=6")
        assert page.evaluate("calls.filter(v=>v.cmd==='agent_send').length===6")
        assert plan["task"] in page.evaluate("calls.filter(v=>v.cmd==='agent_send')[5].text")
        assert page.evaluate("JSON.parse(localStorage.getItem('unicrew.routines.guarded.v1'))[0].enabled===false")
        assert not errors, errors
        print(lang, width, "OK", page.evaluate("answers.length"), flush=True)


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for size in (1360, 420):
                verify(browser, language, size)
        browser.close()
