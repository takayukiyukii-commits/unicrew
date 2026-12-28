"""関連する会話だけを実画面で移動する。外部との通信・実データへの操作は行わない。"""
import json
import sys
from pathlib import Path
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

def verify(browser,lang,width,dest):
    data,main=seed(lang,None)
    project=json.loads(data["unicrew.projects.v1"])[0]
    first,other=project["conversations"]
    first["name"]="新しいページの制作" if lang=="ja" else "Design a landing page"
    other.update(name="原稿の確認" if lang=="ja" else "Review copy",createdAt=2,
                 sideOrigin={"id":"demo","createdAt":1})
    third=dict(other,id="third",createdAt=3,name="別案を比較" if lang=="ja" else "Compare alternatives",
               sideOrigin={"id":"demo","createdAt":1,"fork":True})
    project["conversations"]+=[third,dict(first,id="not-related",name="Unrelated")]
    data["unicrew.offices.v1"]=json.dumps(project["conversations"])
    data["unicrew.projects.v1"]=json.dumps([project])
    data[RUN+"other"]=json.dumps(dict(main,officeId="other",
        log=[dict(id="reply",kind="lead",staffId="claude",text="Draft review",at=200)]))
    data['unicrew.chat-list.v1.["other",2]']=json.dumps(dict(unread=True))
    data["unicrew.settings.v2"]=json.dumps(dict(authMode="subscription",sideView="alone",
        appearance=dict(preset="dark" if lang=="en" else "default")))
    with browser.new_context(locale=lang,viewport=dict(width=width,height=820),service_workers="block") as ctx:
        ctx.set_default_timeout(6000)
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)))
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(e.name))
        page.goto(URL)
        field=page.locator("[data-boss-composer]:visible").first
        field.fill("Keep this draft")
        def open_side():
            if not page.locator(".crew-side-tabs").is_visible():
                page.locator("[data-toggle-side]:visible").first.click()
            page.locator(".crew-side-tabs").wait_for()
        open_side()
        tab=page.locator('[data-side-tab="threads"]')
        page.locator('[data-side-tab="assignments"]').focus()
        page.keyboard.press("ArrowRight")
        expect(tab).to_be_focused()
        page.keyboard.press("Enter")
        nav=page.locator(".crew-related")
        expect(nav.locator("[data-related]")).to_have_count(3)
        expect(nav.locator("[data-related=not-related]")).to_have_count(0)
        expect(nav.locator("[data-related=other] strong")).to_be_visible()
        expect(nav.locator("[data-related=demo]")).to_have_attribute("aria-current","page")
        expect(page.locator(".unicrew-side")).to_have_attribute("data-overlay","false" if width>=1280 else "true")
        if width>=1280:
            assert field.bounding_box()["x"]+field.bounding_box()["width"] < nav.bounding_box()["x"]
        assert nav.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        assert page.locator(".crew-side-tabs").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        page.screenshot(path=str(dest/f"threads-{lang}-{width}.png"))
        nav.locator("[data-related=demo]").focus()
        page.keyboard.press("ArrowDown")
        expect(nav.locator("[data-related=other]")).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.get_by_text("Draft review",exact=True).first).to_be_visible()
        expect(field).to_have_value("")
        if width>=1280:
            expect(nav).to_be_visible()
        open_side()
        expect(nav.locator("[data-related=other]")).to_have_attribute("aria-current","page")
        expect(nav.locator("[data-related=other] strong")).to_have_count(0)
        nav.locator("[data-related=demo]").click()
        expect(field).to_have_value("Keep this draft")
        open_side()
        nav.locator("[data-related-member=codex]").click()
        expect(page.get_by_text("Direct Reply from a test agent",exact=True).first).to_be_visible()
        open_side()
        expect(nav.locator("[data-related-member=codex]")).to_have_attribute("aria-current","page")
        nav.locator("[data-related=demo]").click()
        expect(field).to_have_value("Keep this draft")
        assert not errors and not page.evaluate("sent.includes('agent_send')"),errors
        print("UI_RELATED",lang,width,"ok",flush=True)

if __name__=="__main__":
    out=Path(sys.argv[1])
    out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p,p.chromium.launch() as browser:
        for locale,width in [("ja",1480),("en",1280),("ja",1760),("ja",740),("en",390)]:
            verify(browser,locale,width,out)
