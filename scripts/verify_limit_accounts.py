"""同じ AI でも契約別に残量を見せ、接続識別子と外した担当の残量を出さない。"""
import json
import time
from verify_chat_recovery import BRIDGE, URL, RUN, expect, route, seed, sync_playwright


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
    t = int(time.time() * 1000) - 10000
    base = dict(at=t, window="five_hour", resetsAt=t + 3600000)
    main["limits"] = [dict(base, utilization=0.3)] + [
        dict(base, utilization=spent, cliProfile=key * 64) for key, spent in [("a", 1), ("b", 0.41), ("c", 0.09)]
    ]
    data["unicrew.projects.v1"] = json.dumps(projects)
    data["unicrew.offices.v1"] = json.dumps(projects[0]["conversations"])
    data[RUN + "demo"] = json.dumps(main)
    errors = []
    with browser.new_context(locale=lang, viewport={"width": width, "height": 840}, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)))
        ctx.set_default_timeout(12000)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.wait_for()
        if not page.locator("aside:visible .crew-agent-row").count():
            page.keyboard.press("Control+b")
        section = page.locator("aside:visible details").filter(has=page.locator("[data-limit-row]"))
        section.locator("summary").first.click()
        rows = section.locator("[data-limit-row]")
        expect(rows).to_have_count(3)
        for name, value in [("いつもの接続" if lang == "ja" else "Default connection", 70),
                            ("Orchestrator(Claude)", 0), ("Claude 2", 59)]:
            meter = rows.filter(has_text=name).locator("progress")
            expect(meter).to_be_visible()
            expect(meter).to_have_attribute("value", str(value))
        assert not any(k * 64 in section.inner_text() for k in "abc")
        assert not errors, errors
        print(lang, width, "OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for language in ("ja", "en"):
                for w in (1360, 420):
                    verify(browser, language, w)
        finally:
            browser.close()
