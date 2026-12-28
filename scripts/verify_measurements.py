"""計測を本人が開始し、確認した1回分だけを送ることを配布画面で検査する。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

CASES = """
      window.collect ??= { active:false, reviews:0, sent:[], changes:[] };
      switch(cmd) {
        case "observability_status":
          return { available:true, active:collect.active };
        case "observability_set":
          collect.changes.push(args.active);
          collect.active=args.active;
          return;
        case "observability_prepare": {
          if (!collect.active) throw "MEASUREMENTS_CHANGED";
          const n=++collect.reviews;
          return {
            endpoint: "http://127.0.0.1:4318/v1/metrics",
            body:JSON.stringify({resourceMetrics:[{sample:n}]}),ticket:"snapshot"+n,
            totals:{attempts:13,closed:10,failed:1,elapsedMs:908}
          };
        }
        case "observability_send":
          collect.sent.push(args);
          if(collect.sent.length===1) throw "MEASUREMENTS_UNCONFIRMED";
          return;
"""

def verify(browser,lang,width):
    data,_=seed(lang,None)
    bridge=BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", CASES)
    with browser.new_context(locale=lang,viewport={"width":width,"height":850},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(9000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.clock.install()
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile=page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("privacy")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "プライバシーと合言葉" if lang=="ja" else "Privacy & keys", exact=True).first.click()
        def item(key):
            return page.locator(f'[data-measure="{key}"]')
        def click(key):
            item(key).click()
        heading=page.get_by_test_id("setting-measurements")
        status=page.locator(".set-group").filter(has=heading).get_by_role("status")
        expect(item("start")).to_be_visible()
        assert page.evaluate("collect.changes.length===0&&!collect.active")
        click("start")
        click("review")
        preview=item("preview")
        expect(preview).to_contain_text('http://127.0.0.1:4318/v1/metrics')
        expect(preview).to_contain_text('{"resourceMetrics":[{"sample":1}]}')
        for count in ("13","10","908"):
            expect(preview).to_contain_text(count)
        assert preview.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        click("cancel")
        click("review")
        expect(preview).to_be_visible()
        page.wait_for_timeout(80)
        page.clock.fast_forward(91_000)
        expect(preview).to_have_count(0)
        assert page.evaluate("collect.sent.length===0")
        click("review")
        click("send")
        expect(status).to_contain_text("確認できません" if lang=="ja" else "could not confirm")
        expect(item("send")).to_have_count(0)
        click("review")
        click("send")
        expect(status).to_contain_text("受け取り" if lang=="ja" else "received")
        click("review")
        click("stop")
        expect(preview).to_have_count(0)
        expect(item("start")).to_be_visible()
        assert page.evaluate("collect.sent")==[{"ticket":"snapshot3"},{"ticket":"snapshot4"}]
        assert page.evaluate("collect.changes")==[True,False]
        assert not errors,errors
        print(lang,width,"off/start/cancel/expire/uncertain/send/stop OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
