"""配布用の out を Python Playwright と Chromium で検査する。通信と実アプリへの操作は行わない。"""
import json
import os
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright

# 直す前の版でも同じ検査を回せるように、画面の置き場を UNICREW_SCREEN で替えられる。
OUT = Path(os.environ.get("UNICREW_SCREEN") or Path(__file__).resolve().parents[1] / "out").resolve()
VERSION = json.loads((OUT.parent / "package.json").read_text(encoding="utf8"))["version"]
URL = "https://unicrew.local.test"
RUN = "unicrew.projects.run.v1."
REPLY = "Reply from a test agent"


def route(request):
    url = urlsplit(request.request.url)
    if url.scheme != "https" or url.netloc != "unicrew.local.test":
        request.abort()
        return
    path = (OUT / (unquote(url.path).lstrip("/") or "index.html")).resolve()
    if path.is_relative_to(OUT) and path.is_file():
        request.fulfill(path=path)
    else:
        request.fulfill(status=404, body="")


def seed(lang, recovering):
    team = [dict(id=name, provider=name, lead=i == 0, model="sonnet", manual="", deptId=None)
            for i, name in enumerate(["claude", "codex"])]
    first = dict(id="demo", name="First", workspace="D:/fixture", staff=team, theme="day",
                 departments=[], createdAt=1, updatedAt=1, tagline="")
    offices = [first, dict(first, id="other", name="Second")]
    project = dict(id="folder:d:/fixture", workspace=first["workspace"], conversations=offices)
    main = dict(officeId="demo", staff={"claude": dict(status="idle")},
                log=[dict(id="a", kind="boss", staffId=None, text="Old question", at=1),
                     dict(id="b", kind="lead", staffId="claude", text=REPLY, at=2)],
                threads={"codex": [dict(id="c", role="out", text="Direct " + REPLY, at=3)]})
    data = {"unicrew.locale": lang, "unicrew.walkthroughDone": "v1", "unicrew.lastSeenVersion": VERSION,
            "unicrew.projects.active.v1": json.dumps("demo"), "unicrew.offices.v1": json.dumps(offices),
            "unicrew.projects.v1": json.dumps([project]), RUN+"demo": json.dumps(main),
            "unicrew.settings.v2": json.dumps({"authMode": "subscription"})}
    if recovering:
        data[RUN+recovering] = json.dumps(dict(main, officeId=recovering, busy=True,
                                               staff={"claude": dict(status="working", started=True)}))
    return data, main


BRIDGE = """
if (location.origin === "https://unicrew.local.test" && self === top) {
  if (!localStorage.fixture) {
    for (const [key, value] of Object.entries(DATA)) localStorage.setItem(key, value);
    localStorage.fixture = 'ready';
  }
  let seq = 0;
  window.sent = [];
  const callbacks = new Map(), handlers = new Set();
  window.calls = [];
  window.emitAgent = value => {
    for (const id of handlers) callbacks.get(id)?.({payload:JSON.stringify(value)});
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener:(_,id) => handlers.delete(id)};
  window.__TAURI_INTERNALS__ = {
    transformCallback: fn => { callbacks.set(++seq,fn); return seq; },
    unregisterCallback: id => callbacks.delete(id),
    async invoke(cmd, args) {
      switch (cmd) {
        case "desktop_access": return {mode:"existing"};
        case 'plugin:event|listen':
          if (args.event === 'agent:event') handlers.add(args.handler);
          return args.handler;
        case 'plugin:app|version': return APP_VERSION;
        case 'plugin:dialog|message':
          window.dialogs = (window.dialogs ?? 0) + 1;
          return args.buttons.OkCancelCustom[window.rejectChange ? 1 : 0];
        case 'claude_status': return {installed:true, logged_in:true, version:'2.1.252'};
        case 'codex_status': return {installed:true, logged_in:true, version:'0.178.0'};
        case 'agent_start': case 'agent_send': case 'agent_stop':
          window.sent.push(cmd);
          window.calls.push({cmd, id:args.req.session_id, text:args.req.text});
          return;
        case 'default_shell': return {program:'mock',args:[],label:'Mock'};
        case 'path_exists': return true;
        case 'list_directory': return [];
        case 'workspace_status': return {paths:[], history:{branch:'main',commits:[]}};
        case 'reference_names': return {entries:[]};
        case 'threads_load_all': return {threads:[],broken:[],exit_errors:[]};
        default: return null;
      }
    }
  };
}
""".replace("APP_VERSION", json.dumps(VERSION))


def details(page):
    """会話の右上の詳細のカード。広い画面では自分で開くので、ボタンが「閉じている」のまま落ち着いたときだけ押して出す。"""
    toggle = page.locator("[data-toggle-details]:visible").first
    toggle.wait_for()
    card = page.locator("[data-thread-details-card]")
    for _ in range(12):
        try:
            card.wait_for(timeout=600)
            return card
        except PlaywrightTimeout:
            # 混んだ PC では開くのが遅れる。開きかけを押すと、出たカードを自分で閉じてしまう。
            if toggle.get_attribute("aria-expanded") == "false":
                toggle.click()
    raise AssertionError("詳細のカードが出ない")


# 会話のフォルダが local/demo につながっているときの一覧。github_inbox を見る検査が switch の先頭に足す。
INBOX = 'case "github_inbox": return {viewer:"sample-user",here:"local/demo",rows:[],more:false,unread:[]};'


def github_details(page, kind="pulls"):
    """右上のカード → 一覧 →「くわしく見る・AI に頼む」。ブランチの検査や返信まで扱う窓を返す。"""
    details(page).locator(f"[data-github-entry={kind}]").click()
    page.locator("dialog[data-github-inbox][open] [data-inbox-detail]").click()
    panel = page.locator("dialog[data-github-dialog][open]")
    panel.wait_for()
    return panel


def recovery(ctx, lang, name, main):
    owner = ctx.new_page()
    owner.goto(URL + "/unused")
    owner.evaluate("""id => new Promise(ready => navigator.locks.request(
        'unicrew.open-conversation.'+id, {mode:'shared'}, () => new Promise(() => ready(true))))""", name)
    page = ctx.new_page()
    page.goto(URL)
    page.locator(".crew-shell").first.wait_for()
    key = RUN + name
    read = "key => JSON.parse(localStorage.getItem(key))"
    if name == "demo":
        title = "会話を読み直す" if lang == "ja" else "Reload conversation"
        button = page.get_by_role("button", name=title, exact=True)
        button.wait_for()
        main["log"][-1]["text"] = "Saved elsewhere"
        owner.evaluate("([k,v])=>localStorage.setItem(k,v)", [key, json.dumps(main)])
        owner.close()
        button.click()
        expect(page.get_by_text("Saved elsewhere", exact=True).first).to_be_visible()
        expect(button).not_to_be_visible()
        assert page.evaluate(read, key)["log"][-1]["text"] == "Saved elsewhere"
    else:
        expect(page.get_by_text(REPLY, exact=True).first).to_be_visible()
        assert page.evaluate(read, key)["busy"]
        owner.close()
        # 窓を閉じた直後はブラウザがロックを解放中のことがある。解放を確かめてから再起動する。
        page.evaluate("""id => navigator.locks.request('unicrew.open-conversation.'+id,
            {mode:'exclusive',signal:AbortSignal.timeout(5000)}, () => true)""",name)
        page.reload()
        page.wait_for_function("k => JSON.parse(localStorage.getItem(k)).busy === false", arg=key)
        result = page.evaluate(read, key)
        assert result["staff"]["claude"]["status"] == "idle"
        page.reload()
        expect(page.get_by_text(REPLY, exact=True).first).to_be_visible()
        assert len(page.evaluate(read, key)["log"]) == len(result["log"])
    assert not page.evaluate("sent")


def quote(ctx, direct):
    page = ctx.new_page()
    page.goto(URL)
    page.locator("[data-boss-composer]:visible").first.wait_for()
    if direct:
        if not page.locator("aside:visible .crew-agent-row").count():
            page.keyboard.press("Control+b")
        page.locator("aside:visible").get_by_text("Codex", exact=True).first.click()
    button = page.locator("[data-model-trigger]:visible").first
    entry = page.locator("[data-chat-composer]:visible textarea").first
    dialog = page.locator("[data-model-menu][open]").first
    source = "codex" if direct else "claude"
    target = "claude" if direct else "codex"

    def choose_target():
        # ボタンに出るのはモデル名。切り替える前の接続は一覧で確かめる。
        button.click()
        expect(dialog.locator(f"[data-provider-id={source}]")).to_have_attribute("aria-pressed", "true")
        dialog.locator(f"[data-provider-id={target}]").click()

    entry.fill("Existing draft")
    choose_target()
    expect(dialog.locator("[data-provider-quote]")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    expect(entry).to_have_value("Existing draft")
    entry.fill("")
    for cancel in (True, False):
        page.evaluate("v => window.rejectChange=v", cancel)
        choose_target()
        dialog.locator("details:has([data-provider-quote]) > summary").click()
        check = dialog.locator("[data-provider-quote]")
        expect(check).not_to_be_checked()
        check.check()
        dialog.locator("[data-switch-provider]").click()
        page.wait_for_function("n=>window.dialogs===n", arg=1 if cancel else 2)
        if cancel:
            expect(entry).to_have_value("")
            # 取り消した場合は選択中のメニューを閉じ、次に開いた時に元の接続を再確認する。
            if dialog.count():
                page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    expected = "> " + ("Direct " if direct else "") + REPLY
    expect(entry).to_have_value(re.compile(re.escape(expected)))
    assert "Old question" not in entry.input_value()
    button.click()
    expect(dialog.locator(f"[data-provider-id={target}]")).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    assert not page.evaluate("sent")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def delegation(ctx):
    page = ctx.new_page()
    page.goto(URL)
    field = page.locator("[data-boss-composer]:visible").first
    field.fill("Check one file")
    field.press("Enter")
    if field.input_value():
        field.press("Control+Enter")

    def send(number):
        page.wait_for_function("n => calls.filter(x=>x.cmd==='agent_send').length >= n", arg=number)
        return page.evaluate("n => calls.filter(x=>x.cmd==='agent_send')[n-1]", number)

    def reply(agent, text, complete=True):
        page.evaluate("emitAgent", dict(kind="assistant_text", session_id=agent, text=text))
        if complete:
            page.evaluate("emitAgent", dict(kind="result", session_id=agent, subtype="success",
                                           cost_usd=None, usage=None))

    lead = send(1)["id"]
    reply(lead, "[[依頼:codex@codex.1]]\nCheck file A\n[[/依頼]]")
    member = send(2)
    assert member["id"] != lead and "Check file A" in member["text"]
    reply(member["id"], "Partial answer", False)
    if not page.locator("aside:visible .crew-agent-row").count():
        page.keyboard.press("Control+b")
    page.locator("aside:visible .crew-agent-row").filter(has_text="Codex").first.click()
    stop = page.locator("[data-delegated-task=task_stop]:visible")
    page.evaluate("window.rejectChange=true")
    stop.click()
    page.wait_for_function("window.dialogs===1")
    assert page.evaluate("!sent.includes('agent_stop')")
    page.evaluate("window.rejectChange=false")
    stop.click()
    summary = send(3)
    assert summary["id"] == lead and "Partial answer" not in summary["text"]
    expect(page.locator("[data-stopped]")).to_have_count(1)
    assert page.evaluate("calls.filter(x=>x.cmd==='agent_stop').map(x=>x.id)") == [member["id"]]
    reply(member["id"], "Stale reply")
    reply(lead, "Acknowledged")
    resume = page.locator("[data-delegated-task=task_resume]:visible")
    resume.click()
    continued = send(4)
    assert continued["id"] != lead and "Check file A" in continued["text"]
    reply(continued["id"], "Final answer")
    assert "Final answer" in send(5)["text"]
    reply(lead, "Received [[完了]]")
    expect(page.get_by_text("Stale reply")).to_have_count(0)
    expect(page.get_by_text("Final answer", exact=True).first).to_be_visible()
    expect(page.locator("[data-delegated-task]")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert page.evaluate("sent.filter(x=>x==='agent_send').length") == 5


def verify(browser, lang, case):
    data, main = seed(lang, case if case in ("demo", "other") else None)
    errors = []
    width = 420 if lang == "en" else 1360
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840},
                             service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.on("page", lambda p: p.on("pageerror", lambda e: errors.append(str(e))))
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))
        ctx.set_default_timeout(20000)
        if case in ("demo", "other"):
            recovery(ctx, lang, case, main)
        elif case == "delegation":
            delegation(ctx)
        else:
            quote(ctx, case == "direct")
        assert not errors, errors
        print(lang, case, "OK", flush=True)


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for scenario in ("other", "demo", "main", "direct", "delegation"):
                verify(browser, language, scenario)
        browser.close()
