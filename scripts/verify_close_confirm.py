"""確認の要否を操作別に変更し、通常の削除と一括削除を区別する。使い捨ての履歴で実施する。"""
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

        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile = page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("general")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "一般" if lang == "ja" else "General", exact=True).first.click()

        def setting(key):
            return page.get_by_test_id("setting-"+key).first

        def change(key, value):
            field = setting(key)
            expect(field).to_be_checked(checked=not value)
            field.click()
            expect(field).to_be_checked(checked=value)
            page.wait_for_function("p => JSON.parse(localStorage['unicrew.settings.v2'])[p.key]===p.value",
                                   arg=dict(key=key, value=value))

        change("confirmThreadArchive", True)
        change("confirmThreadUnpin", True)
        page.evaluate("window.rejectChange=true")
        setting("confirmThreadDelete").click()
        expect(setting("confirmThreadDelete")).to_be_checked()
        expect(setting("confirmThreadDelete")).to_be_enabled()
        assert page.evaluate("window.dialogs===1")
        page.evaluate("window.rejectChange=false")
        change("confirmThreadDelete", False)
        change("confirmTerminalClose", False)
        assert page.evaluate("window.dialogs===3")
        page.reload()
        page.locator("[data-boss-composer]:visible").first.wait_for()
        current("Beta")
        page.evaluate("window.rejectChange=true")
        quick("Gamma","archived")
        page.wait_for_function("window.dialogs===1")
        expect(row("Gamma")).to_be_visible()
        page.evaluate("window.rejectChange=false")
        quick("Gamma","archived")
        expect(row("Gamma")).not_to_be_visible()
        undo()
        expect(row("Gamma")).to_be_visible()
        menu("Gamma","button:first-of-type")
        dialog = page.locator("[data-sort-dialog]")
        dialog.locator("[data-place=pinned]").click()
        expect(dialog).to_have_count(0)
        page.evaluate("window.rejectChange=true")
        menu("Gamma","button:first-of-type")
        dialog.locator("[data-place=normal]").click()
        page.wait_for_function("window.dialogs===3")
        expect(dialog).to_be_visible()
        page.evaluate("window.rejectChange=false")
        dialog.locator("[data-place=archived]").click()
        expect(dialog).to_have_count(0)
        assert page.evaluate("window.dialogs===4 && lastRemoval.includes('Gamma')")
        undo()
        expect(row("Gamma")).to_be_visible()
        menu("End", "button.text-red-600")
        page.wait_for_function("JSON.parse(localStorage['unicrew.projects.v1'])[0].conversations.length===4")
        assert page.evaluate("window.dialogs===4")
        pick("Beta","Delta")
        page.evaluate("window.rejectChange=true")
        page.locator("[data-bulk-delete]").click()
        page.wait_for_function("window.dialogs===5")
        assert len(records())==4
        assert not page.evaluate("sent.includes('agent_send')")
        assert not errors, errors
        print(lang,width,"confirmations OK",flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for language in ("ja", "en"):
            for viewport in (1360, 420):
                verify(browser, language, viewport)
        browser.close()
