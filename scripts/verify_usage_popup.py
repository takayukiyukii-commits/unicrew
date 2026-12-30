"""使用量の窓は開くだけで残りを出し、開いている間は自動で聞き直す。提供元には接続しない。"""
import json
import sys
import time
from pathlib import Path
from verify_chat_recovery import BRIDGE, URL, RUN, details, expect, route, seed, sync_playwright

MOCK = """
      window.usageCalls ??= [];
      switch(cmd) {
        case "claude_status": return {installed:true,logged_in:true,version:"2.1.252"};
        case "codex_status": return {installed:true,logged_in:true,version:"0.178.0"};
        case "antigravity_status": return {installed:true,logged_in:true,version:"1.4.2"};
        case "cli_profiles": return [
          {id:"a".repeat(64),name:"Office",provider:"codex",custom:false},
          {id:"b".repeat(64),name:"Office",provider:"codex",custom:false},
        ];
        case "account_usage":
          usageCalls.push(args);
          if (window.errorUsage) throw "PRIVATE_FAKE";
          if (args.provider==="antigravity") return [{remaining:92,resetsAt:Date.now()+493210000,account:"PRIVATE_FAKE"}];
          if (args.provider==="claude") return [
            {remaining:window.later ? 60 : 76, minutes:300, resetsAt:Date.now()+3950000},
            {remaining:61, minutes:10080, resetsAt:Date.now()+198050000}, {remaining:100, minutes:10080, name:"Opus"}];
          return [{remaining:args.id ? 48 : 68, minutes:10080, resetsAt:Date.now()+522030000}];
"""


def verify(browser, out, lang, width):
    data, run = seed(lang, None)
    now = int(time.time()*1000)
    # 会話の返答で届いた残り。聞いた値の方が新しいので、画面には聞いた値が出る
    run["limits"] = [dict(source="claude", window="five_hour", at=now-60000, utilization=.5, resetsAt=now+3950000)]
    data[RUN+"demo"] = json.dumps(run)
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", appearance=dict(
        preset="dark" if lang == "en" else "default", motion="reduce")))
    with browser.new_context(locale=lang, viewport=dict(width=width, height=870), timezone_id="Asia/Tokyo",
                             service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", MOCK))
        ctx.set_default_timeout(5000)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda err: errors.append(err.name))
        page.clock.install()
        page.goto(URL)
        # 開いた直後は、画面が入力欄へ焦点を移す。それより先に動かすと、押したキーが入力欄に入ってしまう
        expect(page.locator("[data-boss-composer]:visible").first).to_be_focused()
        trigger = details(page).locator("button[data-usage-open]")
        assert not page.evaluate("window.usageCalls?.length")
        trigger.focus()
        page.keyboard.press("Enter")
        panel = page.locator("dialog[data-usage-panel][open]")
        panel.wait_for()

        # 押さなくても、つながっている AI と登録した接続の残りが、枠ごとに出る
        claude, codex = (panel.locator(f"[data-quota-provider={name}]") for name in ("claude", "codex"))
        expect(claude.locator("[role=meter]")).to_have_count(3)
        expect(codex).to_have_count(3)
        expect(panel.locator("[role=meter]")).to_have_count(7)
        names = ["5時間の枠", "週間の枠", "週間の枠 · Opus"] if lang == "ja" else ["5-hour limit", "Weekly limit", "Weekly limit · Opus"]
        assert claude.locator(".usage-label > span").all_inner_texts() == names
        assert [m.get_attribute("aria-valuenow") for m in claude.locator("[role=meter]").all()] == ["76", "61", "100"]
        assert codex.locator("bdi").all_inner_texts() == ["Office (1)", "Office (2)"]
        assert ("6日1時間" if lang == "ja" else "6d 1h") in codex.first.inner_text()
        assert page.evaluate("usageCalls.length") == 5
        # 窓を閉じるボタンのほかに、押す所は無い
        expect(panel.locator("button")).to_have_count(1)
        assert panel.evaluate("node=>[node,...node.querySelectorAll('section,.usage-window')].every(x=>x.scrollWidth<=x.clientWidth+2)")
        page.screenshot(path=str(out/f"usage-{lang}-{width}.png"), animations="disabled")

        # 5分たつと、自動で新しい値に替わる
        page.evaluate("window.later=true")
        page.clock.fast_forward(330_000)
        expect(claude.locator("[role=meter]").first).to_have_attribute("aria-valuenow", "60")
        assert page.evaluate("usageCalls.length") == 10
        # 聞けなかったときは、前の値を残して知らせる
        page.evaluate("window.errorUsage=true")
        page.clock.fast_forward(330_000)
        expect(claude.get_by_role("status")).to_be_visible()
        expect(claude.locator("[role=meter]").first).to_have_attribute("aria-valuenow", "60")
        assert "PRIVATE_FAKE" not in panel.inner_text()

        env, provider = panel.locator("select").all()
        env.select_option("local")
        expect(codex).to_have_count(1)
        env.select_option(index=2)
        expect(panel.locator("section")).to_have_count(1)
        provider.select_option("claude")
        expect(panel.locator("section")).to_have_count(0)

        # 閉じたら聞かない
        page.keyboard.press("Escape")
        expect(panel).to_have_count(0)
        expect(trigger).to_be_focused()
        calls = page.evaluate("usageCalls.length")
        page.clock.fast_forward(6*60000)
        page.clock.fast_forward(6*60000)
        assert page.evaluate("usageCalls.length") == calls and not page.evaluate("sent.length")
        assert "PRIVATE_FAKE" not in page.evaluate("JSON.stringify(localStorage)")
        assert not errors, errors
        print("UI_USAGE", lang, width, "OK", flush=True)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        for kind in ("chromium", "webkit"):
            with getattr(p, kind).launch() as b:
                for language in ("ja", "en"):
                    for w in (1440, 390):
                        verify(b, folder, language, w)
