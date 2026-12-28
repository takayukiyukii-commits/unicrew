"""実画面に架空のPCと返事だけを渡す。外部の通信はすべて遮断する。"""
import json
import sys
from pathlib import Path

from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

REPLIES = """
        case "desktop_access":
          return {mode:window.mode,signedOut:window.removed};
        case "owner_link": {
          const action=args.request.action;
          window.calls.push(action);
          if(action==="info")return {available:true,supported:true,installed:true,
            signed:mode==="kept",kept:mode==="kept",host:"fixture"};
          if(action==="poll") {
            if(window.offline)throw "CONNECTION_OFFLINE";
            return {phase:"paired",host:"fixture",kept:true,expires:"2027-12-28T00:00:00Z",
              limits:{outside:true,remote:"control",askOnly:false},grants:[],hooks:[]};
          }
          if(action==="peers")return [];
          throw Error("unexpected action");
        }
"""


def verify(browser, out, theme, scenario, mode):
    data, _ = seed("ja", None)
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription",
                                                appearance=dict(preset=theme, motion="reduce")))
    projects = json.loads(data["unicrew.projects.v1"])
    for office, title in zip(projects[0]["conversations"], ["今週の予定", "打ち合わせの準備"]):
        office["name"] = title
        office["staff"] = [dict(office["staff"][1], lead=True)]
    data["unicrew.projects.v1"] = json.dumps(projects)
    data["unicrew.offices.v1"] = json.dumps(projects[0]["conversations"])
    data["unicrew.projects.run.v1.demo"] = json.dumps(dict(officeId="demo",
        staff={"codex": dict(status="idle")}, threads={}, log=[
            dict(id="a", kind="boss", staffId=None, text="今週の予定を整理して。", at=1),
            dict(id="b", kind="lead", staffId="codex", text="打ち合わせと資料の準備に分けました。", at=2)]))
    setup = f"window.mode={json.dumps(mode)};window.removed=false;window.offline={str(scenario=='offline').lower()};"
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("window.sent = [];", setup + "window.sent = [];")
    bridge = bridge.replace('case "desktop_access": return {mode:"existing"};', REPLIES)
    with browser.new_context(locale="ja", viewport={"width": 1360, "height": 900},
                             color_scheme=theme, service_workers="block") as ctx:
        ctx.set_default_timeout(10000)
        ctx.route("**/*", route)
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda exc: errors.append(exc.name))
        page.goto(URL)
        if mode == "kept":
            page.locator(".crew-shell").first.wait_for()
            page.wait_for_function("calls.includes('poll')")
            page.locator('.crew-header [data-owner-active][data-phone-tone="idle"]').wait_for()
            if scenario == "removed":
                page.evaluate("window.mode='required';window.removed=true;dispatchEvent(new Event('focus'))")
            else:
                page.keyboard.press("Control+Shift+p")
                palette = page.locator("[data-command-palette] input")
                palette.fill("自分の端末をつなぐ")
                palette.press("Enter")
                panel = page.locator("[data-device-panel][open]")
                expect(panel.locator("[data-owner-expiry]")).to_have_text("この PC では、サインインしたままです")
                expect(panel.locator("[data-device-logout]")).to_be_visible()
                if scenario == "offline":
                    expect(panel).to_contain_text("UNIHUB につながりません")
                assert "2027" not in panel.inner_text()
        if mode == "checking":
            expect(page.get_by_text("サインインを確かめています…", exact=True)).to_be_visible()
            assert not page.locator(".crew-shell").count()
        if scenario in ("signin", "removed"):
            login = page.locator("[data-desktop-login][open]")
            expect(login.locator("[data-device-name]")).to_be_visible()
            expect(login).to_contain_text("共用の PC")
            if scenario == "removed":
                expect(login).to_contain_text("この PC はサインアウトされています")
        if mode == "kept":
            page.wait_for_function("side=>document.documentElement.dataset.canvasSide===side", arg=theme)
        else:
            page.evaluate("side=>document.documentElement.dataset.themeSide=side", theme)
        page.evaluate("document.fonts.ready")
        assert page.evaluate("""!calls.some(x=>['begin','share','signout'].includes(x)) &&
            !/proof|hub-signin/.test(JSON.stringify(localStorage)) &&
            Array.from(document.querySelectorAll('dialog[open]')).every(e=>e.scrollWidth<=e.clientWidth+1)""")
        assert not errors, errors
        page.screenshot(path=str(out / f"{scenario}-{theme}.png"), animations="disabled")
        print(scenario, theme, "OK", flush=True)


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(headless=True)
        for side in ["light", "dark"]:
            for name, access in [("signin", "required"), ("checking", "checking"), ("kept", "kept"),
                                 ("offline", "kept"), ("removed", "kept")]:
                verify(chromium, folder, side, name, access)
        chromium.close()
