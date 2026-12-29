"""右上のカードで「プルリクエスト」「課題」を押すと、フォルダを選ばせずに一覧が出る。

GitHub への接続・サインイン・外のブラウザーは全部架空の応答で、外部とは通信しない。
使い方: python scripts/verify_github_list.py [写真の置き場]
直す前の版で落ちることを確かめるときは、環境変数 UNICREW_SCREEN にその版の out を渡す。
"""
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from verify_chat_recovery import BRIDGE, URL, details, expect, route, seed, sync_playwright

LANG = {lang: json.loads((Path(__file__).resolve().parents[1] / f"lib/messages/{lang}/chat.json").read_text(encoding="utf8"))
        for lang in ("ja", "en")}


def row(group, repo, number, title, state="open", author="sample-user"):
    return dict(group=group, repo=repo, number=number, title=title, state=state, author=author,
                url=f"https://github.com/{repo}/pull/{number}", updated="2026-01-01T00:00:00Z")


def answer(here=None, rows=(), more=False, unread=()):
    return dict(viewer="sample-user", here=here, rows=list(rows), more=more, unread=list(unread))


ROWS = [row("review", "team/site", 204, "Review the checkout copy", author="partner"), row("mine", "sample-user/tool", 7, "Fix the installer"),
        row("other", "sample-user/lib", 88, "Update a dependency", author="helper")]
HERE = [row("here", "local/demo", 12, "Open the card from the start"), *ROWS]
OLD = [row("mine", "sample-user/tool", 6, "Align the setting labels", "merged")]
# window.reply = 次の応答。種類と「閉じた物」ごとに替えられ、文字ならその理由で失敗させる。
MOCK = """
      window.reads ??= []; window.pages ??= []; window.listeners ??= [];
      window.emitEvent ??= (event, payload) => listeners.filter(l => l.event === event).forEach(l => callbacks.get(l.handler)?.({event, payload}));
      switch (cmd) {
        case "plugin:event|listen": listeners.push(args); if (args.event === "agent:event") handlers.add(args.handler); return args.handler;
        case "resource_snapshot": return {cpu_percent:24,memory_percent:52,free_bytes:null};
        case "cli_profiles": return [];
        case "workspace_change_list": case "workspace_status": throw "NOT_A_REPO";
        case "github_project": throw "GITHUB_REMOTE";
        case "github_inbox": {
          reads.push(args);
          await new Promise(done => setTimeout(done, window.delay ?? 60));
          const all = window.reply ?? REPLY, now = all[args.section + (args.closed ? "-closed" : "")] ?? all;
          if (now.error) throw now.error;
          return now;
        }
        case "github_sign_in": window.signId = args.id; return new Promise((yes, no) => { window.signedIn = yes; window.signFailed = no; });
        case "github_sign_in_stop": if (args.id !== window.signId) return null; window.signStopped = (window.signStopped ?? 0) + 1; window.signFailed?.("GITHUB_SIGNIN_STOPPED"); return null;
        case "plugin:shell|open": case "plugin:opener|open_url": case "open_external_url": pages.push(args); return null;
"""


def start(browser, reply, lang="ja", width=1536, workspace="D:/fixture", settings=None):
    data, _ = seed(lang, None)
    project = json.loads(data["unicrew.projects.v1"])[0]
    project["workspace"] = workspace
    for office in project["conversations"]:
        office["workspace"] = workspace
    data["unicrew.projects.v1"] = json.dumps([project])
    data["unicrew.offices.v1"] = json.dumps(project["conversations"])
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", **(settings or {})))
    ctx = browser.new_context(locale=lang, viewport=dict(width=width, height=832), service_workers="block")
    ctx.route("**/*", route)
    ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", MOCK.replace("REPLY", json.dumps(reply))))
    ctx.set_default_timeout(6000)
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.goto(URL)
    page.locator("[data-boss-composer]:visible").first.wait_for()
    return ctx, page


def press(page, kind):
    entry = details(page).locator(f"[data-github-entry={kind}]")
    if not entry.count():  # 直す前の版では左の一覧にある
        entry = page.locator(f"[data-github-entry={kind}]:visible").first
    entry.click()
    box = page.locator("dialog[open]")
    box.wait_for()
    return box


def never(page, box, lang):
    """「リポジトリを選んでください」を、どの場面でも出さない。横にもはみ出さない。"""
    assert LANG[lang]["github.chooseFolder"] not in page.locator("body").inner_text(), "リポジトリを選ばせている"
    assert box.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
    assert not page.errors and not page.evaluate("sent.length"), (page.errors, page.evaluate("sent"))


def listed(box):
    return box.locator("[data-inbox-row]").evaluate_all("list => list.map(e => e.dataset.inboxRow)")


def content(browser, shots):
    """Git ではないフォルダの会話。押すだけで中身が出る・種類と閉じた物を行き来できる・ページが開く。"""
    text = LANG["ja"]
    ctx, page = start(browser, {"pulls": answer(rows=ROWS, more=True), "pulls-closed": answer(rows=OLD), "issues": answer(), "issues-closed": answer()})
    details(page)
    page.wait_for_timeout(200)
    assert page.evaluate("reads.length") == 0, "押す前に GitHub を読んでいる"
    for kind in ("pulls", "issues"):
        box = press(page, kind)
        never(page, box, "ja")
        if kind == "pulls":
            expect(box.locator("[data-inbox-row]")).to_have_count(3)
            assert listed(box) == ["team/site#204", "sample-user/tool#7", "sample-user/lib#88"]
            expect(box.locator("[role=alert]")).to_have_count(0)
            if shots:
                page.screenshot(path=str(shots / "list-folder.png"), animations="disabled")
            box.locator("[data-inbox-closed=true]").click()
            expect(box.locator("[data-inbox-row]")).to_have_count(1)
            assert listed(box) == ["sample-user/tool#6"]
            box.locator("[data-inbox-closed=false]").click()
            expect(box.locator("[data-inbox-row]")).to_have_count(3)
            assert page.evaluate("reads.length") == 2, "行き来するだけで読み直している"
            box.locator("input[type=search]").fill("installer")
            expect(box.locator("[data-inbox-row]")).to_have_count(1)
            box.locator("input[type=search]").fill("")
        else:
            # 0 件でも空の画面にしない。閉じた物へ1回で行ける。
            expect(box.locator("[data-inbox-empty]")).to_contain_text(text["ghList.none"])
            if shots:
                page.screenshot(path=str(shots / "list-empty.png"), animations="disabled")
            box.locator("[data-inbox-step=closed]").click()
            expect(box.locator("[data-inbox-empty]")).to_contain_text(text["ghList.noneClosed"])
        page.keyboard.press("Escape")
        expect(page.locator("dialog[open]")).to_have_count(0)
    first = page.evaluate("reads[0]")
    assert first["section"] == "pulls" and first["closed"] is False and first["here"] == "D:/fixture" and len(first["folders"]) <= 40, first
    never(page, page.locator("body"), "ja")
    assert not page.evaluate("Object.values(localStorage).some(v => v.includes('Review the checkout copy') || v.includes('sample-user/lib'))"), "一覧を保存している"
    ctx.close()
    return "UI_GITHUB_LIST Git でないフォルダ・0件・閉じた物・絞り込み OK"


def repository(browser, shots):
    ctx, page = start(browser, answer("local/demo", HERE, unread=["old/removed"]), lang="en")
    box = press(page, "pulls")
    expect(box.locator("[data-inbox-row]")).to_have_count(4)
    assert box.locator("[data-inbox-group]").evaluate_all("l => l.map(e => e.dataset.inboxGroup)") == ["here", "review", "mine", "other"]
    expect(box.locator("[data-inbox-group=here]")).to_contain_text("local/demo")
    expect(box).to_contain_text("old/removed")
    never(page, box, "en")
    if shots:
        page.screenshot(path=str(shots / "list-repository.png"), animations="disabled")
    ctx.close()
    # 作業フォルダを決めていない会話でも同じに出る
    ctx, page = start(browser, answer(rows=ROWS), workspace=None)
    box = press(page, "pulls")
    expect(box.locator("[data-inbox-row]")).to_have_count(3)
    assert page.evaluate("reads[0].here") is None
    never(page, box, "ja")
    ctx.close()
    return "UI_GITHUB_LIST リポジトリの会話・フォルダなしの会話 OK"


def one_step(browser, shots):
    """gh が無い・つながらない・サインイン前は、次にすることを1つだけ出す。"""
    text = LANG["ja"]
    for error, step, key in (("GITHUB_MISSING", "missing", "ghList.missing"), ("GITHUB_OFFLINE", "retry", "ghList.offline"),
                             ("GITHUB_SIGNIN", "signin", "ghList.signIn")):
        ctx, page = start(browser, dict(error=error))
        box = press(page, "pulls")
        expect(box.locator("[data-inbox-step]")).to_have_count(1)
        expect(box.locator(f"[data-inbox-step={step}]")).to_be_visible()
        expect(box.get_by_role("alert")).to_have_text(text[key])
        assert box.locator("[data-inbox-closed],input[type=search]").count() == 0
        never(page, box, "ja")
        if shots:
            page.screenshot(path=str(shots / f"list-{step}.png"), animations="disabled")
        if step == "retry":
            page.evaluate("r => { window.reply = r }", answer(rows=ROWS))
            box.locator("[data-inbox-step=retry]").click()
            expect(box.locator("[data-inbox-row]")).to_have_count(3)
            # 読めた後で切れたら、前に読んだ分を残して理由を添える
            page.evaluate("window.reply = {error:'GITHUB_OFFLINE'}")
            box.locator("[data-inbox-refresh]").click()
            expect(box.locator("[role=alert]")).to_contain_text(text["ghList.offline"])
            expect(box.locator("[data-inbox-row]")).to_have_count(3)
        if step == "missing":
            page.evaluate("r => { window.reply = r; window.dispatchEvent(new Event('focus')) }", answer(rows=ROWS))
            expect(box.locator("[data-inbox-row]")).to_have_count(3)
        if step == "signin":
            box.locator("[data-inbox-step=signin]").click()
            page.wait_for_function("window.signId")
            page.evaluate("emitEvent('github_sign_in:code', {id: 'someone-else', code: '0000-0000'})")
            page.evaluate("emitEvent('github_sign_in:code', {id: signId, code: 'ABCD-1234'})")
            expect(box.locator("[data-inbox-code]")).to_have_text("ABCD-1234")
            expect(box.locator("[data-inbox-step]")).to_have_count(1)
            if shots:
                page.screenshot(path=str(shots / "list-code.png"), animations="disabled")
            page.evaluate("r => { window.reply = r; signedIn(null) }", answer(rows=ROWS))
            expect(box.locator("[data-inbox-row]")).to_have_count(3)
            assert box.locator("[data-inbox-code]").count() == 0
        ctx.close()
    # 途中でやめたら、待っている物も止める
    ctx, page = start(browser, dict(error="GITHUB_SIGNIN"))
    box = press(page, "issues")
    box.locator("[data-inbox-step=signin]").click()
    page.wait_for_function("window.signId")
    page.evaluate("emitEvent('github_sign_in:code', {id: signId, code: 'ABCD-1234'})")
    box.get_by_text(text["ghList.stop"], exact=True).click()
    page.wait_for_function("window.signStopped >= 1")
    expect(box.locator("[data-inbox-step=signin]")).to_be_visible()
    ctx.close()
    return "UI_GITHUB_LIST gh なし・通信なし・サインイン・やめる OK"


def small(browser, shots):
    """狭い窓・暗い画面・隠す設定。読む間も空にしない。"""
    ctx, page = start(browser, answer("local/demo", HERE), width=560, settings=dict(appearance=dict(preset="dark")))
    page.evaluate("window.delay = 900")
    box = press(page, "pulls")
    expect(box.get_by_role("status").first).to_contain_text(LANG["ja"]["ghList.loading"])
    expect(box.locator("[data-inbox-row]")).to_have_count(4)
    never(page, box, "ja")
    if shots:
        page.screenshot(path=str(shots / "list-narrow-dark.png"), animations="disabled")
    ctx.close()
    ctx, page = start(browser, answer(rows=ROWS), settings=dict(chatHideIssues=True))
    card = details(page)
    expect(card.locator("[data-github-entry=issues]")).to_have_count(0)
    box = press(page, "pulls")
    expect(box.locator("[data-inbox-section]")).to_have_count(1)
    never(page, box, "ja")
    ctx.close()
    return "UI_GITHUB_LIST 狭い窓・暗い画面・隠す設定 OK"


def run(job):
    engine, task, shots = job
    with sync_playwright() as p:
        browser = getattr(p, engine).launch()
        try:
            return engine + " " + task(browser, shots)
        finally:
            browser.close()


if __name__ == "__main__":
    shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    jobs = [(engine, task, shots if engine == "chromium" else None)
            for engine in ("chromium", "webkit") for task in (content, repository, one_step, small)]
    with ThreadPoolExecutor(6) as pool:
        for line in pool.map(run, jobs):
            print(line, flush=True)
