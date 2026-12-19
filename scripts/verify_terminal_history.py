"""配布用の画面とxterm、実際の端末内DBを使って表示・引用・再起動を検査する。シェルとの受け渡しだけ模擬。"""
import json
from verify_chat_recovery import BRIDGE, OUT, URL, expect, route, seed, sync_playwright

TERMINALS = """
  window.shells = []; window.writes = [];
  const sinks = new Map();
  window.display = (id, text) => {
    for (const fn of sinks.values()) fn({payload:{id, data:btoa(text)}});
  };
"""
CASES = """
        case "pty_open":
          shells.push(args);
          return shells.length;
        case "pty_write": writes.push(args); return;
        case "plugin:event|unlisten": sinks.delete(args.eventId); return;
"""
READ = """() => new Promise((resolve, reject) => {
  const open = indexedDB.open("unicrew-terminal-history");
  open.onsuccess = () => {
    const db = open.result, query = db.transaction("display").objectStore("display").getAll();
    query.onsuccess = () => { db.close(); resolve(query.result) };
    query.onerror = () => reject(Error("read"));
  };
  open.onerror = () => reject(Error("open"));
})"""


def verify(browser, lang, width, direct):
    data, _ = seed(lang, None)
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 890}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.set_default_timeout(14000)
        bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("window.sent = [];", "window.sent=[];" + TERMINALS)
        bridge = bridge.replace("switch (cmd) {", "switch (cmd) {" + CASES)
        bridge = bridge.replace("return args.handler;", """
          if (args.event === 'pty://data') sinks.set(args.handler,callbacks.get(args.handler));
          return args.handler;""")
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        save = page.locator("[data-terminal-save]:visible").first
        history = page.locator("[data-terminal-history]:visible").first
        entry = page.locator("[data-chat-composer]:visible textarea").first

        def prepare(draft):
            page.locator("[data-boss-composer]:visible").first.wait_for()
            if direct:
                if not page.locator("aside:visible .crew-agent-row").count():
                    page.keyboard.press("Control+b")
                page.locator("aside:visible").get_by_text("Codex", exact=True).first.click()
            if draft:
                entry.fill("Original")
            page.keyboard.press("Control+j")
            expect(save).to_be_enabled()
            page.wait_for_function("shells.some(s => String(s.cwd).replaceAll('\\\\','/').toLowerCase()==='d:/fixture')")
            return page.evaluate("shells.filter(s=>String(s.cwd).replaceAll('\\\\','/').toLowerCase()==='d:/fixture').at(-1).id")

        try:
            session = prepare(True)
            expect(save).to_have_attribute("aria-pressed", "false")
            page.evaluate("id=>display(id,'TESTLINE\\r\\npassword: OMITME\\r\\n')", session)
            page.evaluate("window.rejectChange=true")
            save.click()
            expect(save).to_be_enabled()
            assert not page.evaluate(READ)
            page.evaluate("window.rejectChange=false")
            save.click()
            expect(history).to_be_visible()
            history.click()
            dialog = page.locator('dialog[open]').first
            expect(dialog).to_contain_text("TESTLINE")
            persisted = json.dumps(page.evaluate(READ))
            assert "TESTLINE" in persisted and "OMITME" not in persisted
            assert "OMITME" not in dialog.inner_text()
            dialog.locator("button").first.click()
            screen = page.locator('[data-staff-shell] .xterm-screen:visible').first
            screen.dblclick(position={"x": 20, "y": 9})
            page.get_by_text("下書きに引用" if lang == "ja" else "Quote in draft", exact=True).first.click()
            expect(entry).to_have_value("Original\n\n> TESTLINE\n")
            assert not page.evaluate("sent")
            page.reload()
            prepare(False)
            expect(history).to_be_visible()
            history.click()
            expect(dialog).to_contain_text("TESTLINE")
            assert not page.evaluate("writes.some(x => JSON.stringify(x).includes('TESTLINE'))")
            dialog.locator("button").first.click()
            save.click()
            expect(save).to_have_attribute("aria-pressed", "false")
            expect(history).to_have_count(0)
            assert not page.evaluate(READ)
            assert not errors, errors
            print(lang, width, direct, "OK", flush=True)
        except Exception:
            print(lang, width, direct, "errors", errors[:3], page.evaluate(
                "()=>({shells:shells.map(s=>[s.program,s.cwd]),text:document.body.innerText.slice(-360)})"))
            raise


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                for direct in (False, True):
                    verify(browser, lang, width, direct)
        browser.close()
