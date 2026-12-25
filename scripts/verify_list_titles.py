"""会話の一覧の行（題・作業中の担当・寸法）と、本人が付けた題の保存を、配布用の画面で確かめる。

- 1行目の題は「本人が付けた題 > いまの仕事の題 > 前からの題」。秘密を含むと判定した指示からは題を作らない
- 2行目は、作業中なら先頭の担当と仕事名（ほかの担当は人数）。題を付け直しても AI は書き換えない
- 行の高さはデスクトップ60px以上・タッチ64px以上。選んだ行と選んでいない行で文字の太さと高さが変わらない
- 一覧から付けた題は userTitle と name の両方に保存する（前の版は name を読む）。前の版の保存（userTitle 無し）もそのまま読める
通信と実アプリへの操作は行わない。
"""
import json
import sys
import time
from pathlib import Path

from verify_chat_recovery import BRIDGE, RUN, URL, VERSION, expect, route, sync_playwright

SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None


def seed(lang):
    now = int(time.time() * 1000)
    team = [dict(id="claude", provider="claude", lead=True, model="sonnet", manual="", deptId=None),
            dict(id="w1", provider="codex", lead=False, model="gpt-5", manual="", deptId=None, assignment=dict(provider="codex", number=1)),
            dict(id="w2", provider="codex", lead=False, model="gpt-5", manual="", deptId=None, assignment=dict(provider="codex", number=2))]

    def office(key, name, i, **extra):
        return dict(id=key, name=name, workspace="D:/fixture", staff=team, theme="day", departments=[],
                    createdAt=now - i * 1000, updatedAt=now - i * 1000, tagline="", **extra)

    def run(key, title=None, private=False, working=()):
        usage = dict(leadTurns=0, staffTurns=0, inputTokens=0, outputTokens=0, startedAt=None)
        if title:
            usage.update(title=title, titlePrivate=private)
        staff = {s["id"]: dict(status="idle") for s in team}
        for sid, job in working:
            staff[sid] = dict(status="working", started=True, **({"job": job} if job else {}))
        return dict(officeId=key, staff=staff, log=[dict(id="a", kind="boss", staffId=None, text="hello", at=1)],
                    reports=[], awaiting=[w for w, _ in working if w != "claude"], permissions=[], usage=usage, busy=bool(working))

    chats = [office("demo", "Legacy main", 0),
             office("job", "Legacy job", 1),
             office("mine", "Legacy mine", 2, userTitle="MY OWN TITLE"),
             office("secret", "Legacy secret", 3),
             office("busy", "Legacy busy", 4)]
    runs = {"demo": run("demo", "Write three headlines\nsecond line"),
            "busy": run("busy", "Busy job", working=[("w1", "コピーライティング" if lang == "ja" else "Copywriting"), ("w2", None)]),
            "job": run("job", "Fix the footer"),
            "mine": run("mine", "AI title that must not win"),
            "secret": run("secret", "token is sk-XXXX", private=True)}
    project = dict(id="folder:d:/fixture", workspace="D:/fixture", conversations=chats)
    data = {"unicrew.locale": lang, "unicrew.walkthroughDone": "v1", "unicrew.lastSeenVersion": VERSION,
            "unicrew.projects.active.v1": json.dumps("demo"), "unicrew.offices.v1": json.dumps(chats),
            "unicrew.projects.v1": json.dumps([project]),
            "unicrew.settings.v2": json.dumps({"authMode": "subscription", "chatSort": "created", "chatIdleDays": 0})}
    for key, value in runs.items():
        data[RUN + key] = json.dumps(value)
    return data


def verify(browser, lang, width, touch):
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 860}, service_workers="block",
                             has_touch=touch, is_mobile=touch) as ctx:
        ctx.set_default_timeout(9000)
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(seed(lang))))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if not page.locator(".crew-project:visible").count():
            page.keyboard.press("Control+b")
        page.locator(".crew-project:visible").first.wait_for()

        def titles():
            return page.locator(".crew-project:visible [data-row-title]").all_inner_texts()

        shown = titles()
        # 本人の題 > 仕事の題 > 前からの題。秘密の指示からは題を作らない
        for want in ("Write three headlines", "Fix the footer", "MY OWN TITLE", "Legacy secret", "Busy job"):
            assert want in shown, (want, shown)
        for never in ("AI title that must not win", "token is sk-XXXX", "second line", "Legacy job", "Legacy main"):
            assert never not in " ".join(shown), (never, shown)

        # 会話の見出しも一覧の行と同じ題を出す
        heading = page.locator("h1:visible")
        assert heading.count() and heading.first.inner_text().strip() == "Write three headlines", heading.all_inner_texts()

        # 作業中の担当：先頭の担当の仕事名と、ほかの人数
        main = page.locator(".crew-project:visible").filter(has_text="Busy job").first
        running = main.locator("[data-list-running]")
        expect(running).to_be_visible()
        want = "実行中・コピーライティング担当 ほか1名" if lang == "ja" else "Running · Copywriting +1 more"
        assert running.inner_text().strip() == want, running.inner_text()
        assert "Codex" in (running.get_attribute("title") or ""), running.get_attribute("title")

        # 寸法：高さ・題の文字・選んだ行で変わらない
        floor = 64 if touch else 60
        rows = page.locator(".crew-project:visible")
        boxes = [rows.nth(i).bounding_box() for i in range(rows.count())]
        assert all(b and b["height"] >= floor - 0.5 for b in boxes), [b and b["height"] for b in boxes]
        style = lambda loc: loc.evaluate("e => { const s = getComputedStyle(e); return [s.fontSize, s.fontWeight] }")
        current = page.locator(".crew-project[aria-current=page]:visible strong").first
        other = page.locator(".crew-project:not([aria-current]):visible strong").first
        assert style(current) == style(other) == ["13px", "600"], (style(current), style(other))
        if SHOTS:
            page.screenshot(path=str(SHOTS / f"list-{lang}-{width}{'-touch' if touch else ''}.png"))

        # 一覧から題を付け直す：userTitle と name の両方に保存し、仕事の題より先に出す。開き直しても残る
        target = page.locator(".crew-list-item:visible").filter(has=page.locator("[data-row-title]", has_text="Fix the footer")).first
        target.locator(".crew-project").click(button="right", position={"x": 9, "y": 10})
        page.locator("[data-thread-menu] [data-rename-list]").click()
        dialog = page.locator("[data-list-title]")
        dialog.locator("input").fill("Renamed by me")
        dialog.locator("[type=submit]").click()
        dialog.wait_for(state="hidden")
        saved = page.evaluate("JSON.parse(localStorage['unicrew.projects.v1'])[0].conversations.find(v => v.id === 'job')")
        assert saved["userTitle"] == "Renamed by me" and saved["name"] == "Renamed by me", saved
        page.reload()
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if not page.locator(".crew-project:visible").count():
            page.keyboard.press("Control+b")
        page.locator(".crew-project:visible").first.wait_for()
        shown = titles()
        assert "Renamed by me" in shown and "Fix the footer" not in shown, shown
        assert not errors, errors
    print(f"OK list_titles {lang} {width}{' touch' if touch else ''}", flush=True)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for lang in ("ja", "en"):
                for width, touch in ((1440, False), (900, False), (390, True)):
                    verify(browser, lang, width, touch)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
