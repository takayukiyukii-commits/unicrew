"""会話を開く順序・行での整理・複数削除の確認。使い捨ての履歴で実施する。"""
import json
import time

from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright


def verify(browser, lang, width):
    errors = []
    data, run = seed(lang, None)
    project = json.loads(data["unicrew.projects.v1"])[0]
    now = int(time.time()*1000)
    chats = [dict(project["conversations"][0], id=key, name=name, createdAt=now-i*1000, updatedAt=now-i*1000)
             for i, (key, name) in enumerate([("one", "Alpha"), ("demo", "Beta"), ("two", "Gamma"),
                                             ("three", "Delta"), ("four", "End")])]
    for chat in chats:
        data[RUN+chat["id"]] = json.dumps(dict(run, officeId=chat["id"]))
    data["unicrew.offices.v1"] = json.dumps(chats)
    project["conversations"] = chats
    data["unicrew.projects.v1"] = json.dumps([project])
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", chatSort="created",
                                                   chatIdleDays=0, chatReminders=dict(tomorrow="08:20")))
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("window.dialogs = (", """
          window.lastRemoval = args.message;
          if (window.otherWindow) localStorage.setItem('unicrew.office.stash.v1.two', '[]');
          window.dialogs = (""")
    with browser.new_context(locale=lang, viewport={"width": width, "height": 890}, service_workers="block") as ctx:
        ctx.set_default_timeout(8000)
        ctx.route("**/*", route)
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()

        def panel():
            if not page.locator(".crew-project:visible").count():
                page.keyboard.press("Control+b")
                page.locator(".crew-project:visible").first.wait_for()

        def row(name):
            return page.locator(".crew-list-item:visible").filter(has=page.get_by_text(name, exact=True)).first

        def current(name):
            page.wait_for_function("v=>JSON.parse(localStorage['unicrew.projects.active.v1'])===v",
                                   arg={"Beta":"demo", "Gamma":"two", "Delta":"three", "End":"four"}[name])
            panel()
            expect(row(name).locator(".crew-project")).to_have_attribute("aria-current", "page")

        def menu(name, attr):
            row(name).locator(".crew-project").click(button="right", position={"x": 9, "y": 10})
            page.locator("[data-thread-menu] "+attr).click()

        def quick(name, action):
            target = row(name)
            target.locator(".crew-project").hover(position={"x": 9, "y": 10})
            target.locator("[data-quick-place='"+action+"']").click()

        def undo():
            page.locator('.crew-projects button[aria-keyshortcuts="Control+Z Meta+Z"]').click()

        def pick(a, b):
            menu(a, "[data-select-many]")
            row(b).locator('input[type=checkbox]').check()
            expect(page.locator(".crew-bulk-check:checked")).to_have_count(2)

        def records():
            return page.evaluate("JSON.parse(localStorage['unicrew.projects.v1'])[0].conversations.map(v=>v.name)")

        current("Beta")
        quick("Beta", "archived")
        current("Gamma")
        undo()
        expect(row("Beta")).to_be_visible()
        quick("Gamma", "tomorrow")
        current("Delta")
        assert page.evaluate("""() => Object.keys(localStorage).some(k => {
          if(!k.startsWith('unicrew.chat-list.v1.') || !k.includes('"two"'))return false;
          const p=JSON.parse(localStorage[k]).position, until=new Date(p.until);
          return p.mode==='later' && until.getHours()===8 && until.getMinutes()===20
            && until.toDateString()!==new Date().toDateString()
        })""")
        undo()
        menu("Alpha", "[data-rename-list]")
        dialog = page.locator("[data-list-title]")
        dialog.locator("input").fill(" ")
        expect(dialog.locator("[type=submit]")).to_be_disabled()
        dialog.locator("input").fill("Renamed")
        dialog.locator("[type=submit]").click()
        dialog.wait_for(state="hidden")
        expect(row("Renamed")).to_be_visible()
        current("Delta")
        pick("Beta","Gamma")
        page.locator("[data-bulk-place=archived]").click()
        expect(row("Gamma")).not_to_be_visible()
        current("Delta")
        undo()
        pick("Beta","Gamma")
        page.locator("[data-bulk-place=tomorrow]").click()
        expect(row("Beta")).not_to_be_visible()
        undo()
        pick("Gamma","Delta")
        page.evaluate("window.rejectChange=true")
        remove = page.locator("[data-bulk-delete]")
        remove.click()
        page.wait_for_function("window.dialogs === 1")
        assert page.evaluate("['Gamma','Delta'].every(n=>window.lastRemoval.includes(n))")
        assert len(records()) == 5
        page.evaluate("window.rejectChange=false;window.otherWindow=true")
        remove.click()
        page.wait_for_function("window.dialogs === 2")
        expect(remove).to_be_enabled()
        assert len(records()) == 5
        page.evaluate("window.otherWindow=false")
        remove.click()
        page.wait_for_function("window.dialogs === 3")
        current("End")
        assert records() == ["Renamed","Beta","End"]
        assert page.evaluate("prefix => ['two','three'].every(id=>!localStorage.getItem(prefix+id))", RUN)
        assert page.evaluate("!localStorage.getItem('unicrew.office.stash.v1.two')")
        assert page.evaluate("!window.sent.includes('agent_send')")
        page.reload()
        page.locator("[data-boss-composer]:visible").first.wait_for()
        current("End")
        menu("End", "button.text-red-600")
        current("Beta")
        assert records() == ["Renamed","Beta"]
        assert not errors, errors
        print(lang, width, "list OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for viewport in (1360, 420):
                verify(browser, language, viewport)
        browser.close()
