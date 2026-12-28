"""実画面で残量の向き、接続、失敗、閉じた後の応答を確認。提供元には接続しない。"""
import json
import sys
import time
from pathlib import Path
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright

MOCK = """
      window.usageCalls ??= [];
      switch(cmd) {
        case "cli_profiles": return [
          {id:"a".repeat(64),name:"Office",provider:"codex",custom:false},
          {id:"b".repeat(64),name:"Office",provider:"codex",custom:false},
        ];
        case "account_usage":
          usageCalls.push(args);
          if (window.holdUsage) await new Promise(resolve=>window.resumeUsage=resolve);
          if (window.errorUsage) throw "PRIVATE_FAKE";
          if (args.provider==="antigravity") return [{remaining:92,resetsAt:Date.now()+493210000}];
          return [{remaining:args.id ? 48 : 68, minutes:10080, resetsAt:Date.now()+522030000}];
"""

def verify(browser, out, lang, width):
    data, run = seed(lang, None)
    now = int(time.time()*1000)
    run["limits"] = [dict(source="claude",window=period,at=now-1000,utilization=used,resetsAt=now+ms)
                     for period,used,ms in [("five_hour",.24,3950000),("seven_day",.39,198050000)]]
    data[RUN+"demo"] = json.dumps(run)
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription",appearance=dict(
        preset="dark" if lang=="en" else "default",motion="reduce")))
    with browser.new_context(locale=lang,viewport=dict(width=width,height=870),timezone_id="Asia/Tokyo",
                             service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK))
        ctx.set_default_timeout(5000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda err:errors.append(err.name))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        trigger=page.locator("[data-usage-open]").first
        if not trigger.is_visible():
            page.locator(".crew-breadcrumb button[aria-expanded=false]").first.click()
        trigger.focus()
        page.keyboard.press("Enter")
        panel=page.locator("dialog[data-usage-panel][open]")
        panel.wait_for()
        codex=panel.locator("[data-quota-provider=codex]")
        expect(codex).to_have_count(3)
        expect(panel.locator("[data-quota-provider=claude] [role=meter]")).to_have_count(2)
        assert "76%" in panel.inner_text() and "61%" in panel.inner_text()
        assert not page.evaluate("usageCalls.length")
        expect(panel.locator("[data-quota-provider=grok] button")).to_have_count(0)
        codex.first.locator("button").click()
        expect(codex.first.locator("[role=meter]")).to_have_attribute("aria-valuenow","68")
        panel.locator("[data-quota-provider=antigravity] button").click()
        expect(panel.locator("[role=meter]")).to_have_count(4)
        assert panel.evaluate("node=>[node,...node.querySelectorAll('section,.usage-window')].every(x=>x.scrollWidth<=x.clientWidth+2)")
        assert ("6日1時間" if lang=="ja" else "6d 1h") in panel.inner_text()
        env,provider=panel.locator("select").all()
        env.select_option("local")
        expect(codex).to_have_count(1)
        page.screenshot(path=str(out/f"usage-{lang}-{width}.png"),animations="disabled")
        env.select_option(index=2)
        provider.select_option("claude")
        expect(panel.locator("section")).to_have_count(0)
        provider.select_option("codex")
        expect(codex.locator("[role=meter]")).to_have_count(0)
        page.evaluate("window.holdUsage=true")
        codex.locator("button").click()
        expect(codex.locator("button")).to_be_disabled()
        env.select_option(index=3)
        expect(codex.locator("button")).to_be_disabled()
        page.evaluate("window.resumeUsage()")
        expect(codex.locator("button")).to_be_enabled()
        expect(codex.locator("[role=meter]")).to_have_count(0)
        env.select_option(index=2)
        expect(codex.locator("[role=meter]")).to_have_attribute("aria-valuenow","48")
        page.evaluate("window.holdUsage=false;window.errorUsage=true")
        codex.locator("button").click()
        expect(codex.locator("[role=alert]")).to_be_visible()
        assert "PRIVATE_FAKE" not in panel.inner_text() and "48%" in panel.inner_text()
        page.evaluate("window.holdUsage=true;window.errorUsage=false")
        codex.locator("button").click()
        page.keyboard.press("Escape")
        expect(panel).to_have_count(0)
        expect(trigger).to_be_focused()
        page.evaluate("window.resumeUsage()")
        trigger.click()
        expect(panel.locator("[data-quota-provider=codex] [role=meter]")).to_have_count(0)
        assert page.evaluate("usageCalls.length") == 5 and not page.evaluate("sent.length")
        assert not errors,errors
        print("UI_USAGE",lang,width,"filters scope retry close isolation OK",flush=True)

if __name__=="__main__":
    out=Path(sys.argv[1])
    out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p, p.chromium.launch() as b:
        for lang in ["ja","en"]:
            for width in [1440,390]:
                verify(b,out,lang,width)
