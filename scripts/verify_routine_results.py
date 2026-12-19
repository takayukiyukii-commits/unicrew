"""見本から一度だけの予定を作り、実行後の状態と履歴を確認。ブラウザの時計だけを進める。"""
import json
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright


def verify(browser,lang,width):
    data,_=seed(lang,None)
    with browser.new_context(locale=lang,viewport={"width":width,"height":810},service_workers="block") as ctx:
        ctx.set_default_timeout(12000)
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)))
        page=ctx.new_page()
        page.clock.install()
        errors=[]
        page.on("pageerror",lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]").first.wait_for()
        panel=page.locator("[data-routines]")

        def open_panel():
            page.keyboard.press("Control+Shift+P")
            bar=page.locator("[data-command-palette] input")
            bar.fill("ルーティーン（定期の仕事）" if lang=="ja" else "Routines (scheduled runs)")
            bar.press("Enter")
            panel.wait_for()

        open_panel()
        samples=panel.locator("[data-routine-example]")
        expect(samples).to_have_count(3)
        samples.first.click()
        assert not page.evaluate("localStorage.getItem('unicrew.routines.v2') && JSON.parse(localStorage['unicrew.routines.v2']).length")
        panel.locator("select:has(option[value='once'])").select_option("once")
        now=page.evaluate("""()=>{
          const d=new Date(Date.now()+10*60000);
          d.setMinutes(d.getMinutes()-d.getMinutes()%5);
          const f=n=>String(n).padStart(2,'0');
          return [d.getFullYear()+'-'+f(d.getMonth()+1)+'-'+f(d.getDate()),f(d.getHours()),f(d.getMinutes())];
        }""")
        panel.locator("input[type=date]").fill(now[0])
        panel.locator("[data-routine-hour]").select_option(now[1])
        panel.locator("[data-routine-minute]").select_option(now[2])
        panel.locator("select:has(option[value=demo])").select_option("demo")
        panel.get_by_role("button",name="ルーティーンを追加" if lang=="ja" else "Add routine",exact=True).click()
        row=panel.locator("[data-routine-row]")
        row.wait_for()
        expect(row.locator("[data-routine-result]")).to_have_count(0)
        panel.locator("button[aria-label]").first.click()
        expect(panel).to_have_count(0)
        assert page.evaluate("!sent.includes('agent_send')")
        page.clock.fast_forward(11*60000)
        page.wait_for_function("sent.includes('agent_send')")
        session=page.evaluate("calls.find(c=>c.cmd==='agent_send').id")
        assert page.evaluate("""()=>{
          const saved=JSON.parse(localStorage['unicrew.routines.guarded.v1'])[0];
          return !saved.enabled && saved.schedule.plan.type==='once' && saved.schedule.plan.lastFiredAt>0;
        }""")
        open_panel()
        expect(row.locator("[data-routine-result]")).to_have_attribute("data-routine-result","running")
        page.evaluate("emitAgent",dict(kind="assistant_text",session_id=session,text="Routine QA [[完了]]"))
        page.evaluate("emitAgent",dict(kind="result",session_id=session,subtype="success",cost_usd=None,usage=None))
        page.wait_for_function("k=>JSON.parse(localStorage[k]).routineResults?.[0]?.state==='reported'",arg=RUN+"demo")
        result=row.locator("[data-routine-result=reported]")
        expect(result).to_be_visible()
        expect(row).not_to_contain_text("Routine QA")
        result.click()
        expect(panel.locator("[data-routine-history]")).to_contain_text("Routine QA")
        page.clock.fast_forward(240000)
        assert page.evaluate("sent.filter(c=>c==='agent_send').length===1")
        assert not errors,errors
        print(lang,width,"OK",flush=True)


if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
