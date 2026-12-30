"""会話の一覧の下の使用量は、この会話の担当が使う接続だけを分けて出し、開くまで聞かない。接続の識別子は出さない。"""
import json
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright

MOCK = """
      window.quotaCalls ??= [];
      switch (cmd) {
        case "claude_status": return {installed:true,logged_in:true,version:"2.1.252"};
        case "codex_status": return {installed:true,logged_in:true,version:"0.178.0"};
        case "cli_profiles": return ["a","b","c"].map((key,i) => ({id:key.repeat(64),name:["本業","副業","外した担当"][i],provider:"claude",custom:false}));
        case "account_usage":
          quotaCalls.push(args);
          return [{remaining:args.id?.[0]==="a" ? 0 : 59,minutes:300,resetsAt:Date.now()+3600000}];
"""


def verify(browser, lang, width):
    data, main = seed(lang, None)
    projects = json.loads(data["unicrew.projects.v1"])
    active = projects[0]["conversations"][0]
    first = active["staff"][0]
    active["staff"] = [
        dict(first, id=staff_id, assignment=dict(provider="claude", number=n), lead=n == 1, cliProfile=key * 64)
        for n, (staff_id, key) in enumerate([("claude", "a"), ("mate", "b")], 1)
    ]
    main.update(staff={s["id"]: dict(status="idle") for s in active["staff"]}, threads={})
    data["unicrew.projects.v1"] = json.dumps(projects)
    data["unicrew.offices.v1"] = json.dumps(projects[0]["conversations"])
    data[RUN + "demo"] = json.dumps(main)
    ja = lang == "ja"
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", MOCK))
        ctx.set_default_timeout(12000)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if not page.locator("aside:visible .crew-agent-row").count():
            page.keyboard.press("Control+b")
        assert not page.evaluate("window.quotaCalls?.length")
        box = page.locator("aside:visible details").filter(has=page.get_by_text("この会話の使用量" if ja else "Usage in this conversation", exact=True)).first
        box.locator("summary").first.click()
        rows = box.locator("[data-quota-provider]")
        expect(rows).to_have_count(2)
        expect(rows.locator("[role=meter]")).to_have_count(2)
        assert rows.locator("bdi").all_inner_texts() == ["本業", "副業"]
        assert [m.get_attribute("aria-valuenow") for m in rows.locator("[role=meter]").all()] == ["0", "59"]
        assert not any(k * 64 in box.inner_text() for k in "abc") and "外した担当" not in box.inner_text()
        # 細い欄でも、横にはみ出さない
        assert box.evaluate("e=>[...e.querySelectorAll('.usage-limits,.usage-window')].every(x=>x.scrollWidth<=x.clientWidth+1)")
        box.get_by_role("checkbox").uncheck()
        expect(rows.locator("[role=meter]").last).to_have_attribute("aria-valuenow", "41")
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as p:
        for kind in ("chromium", "webkit"):
            browser = getattr(p, kind).launch()
            try:
                for language in ("ja", "en"):
                    for w in (1360, 420):
                        verify(browser, language, w)
            finally:
                browser.close()
