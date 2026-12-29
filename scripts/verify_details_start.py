"""右上のカードを広い画面では最初から出し、閉じたことを会話の移動と起動し直しの後も覚える。左の一覧に同じ行を残さない。

使い方: python scripts/verify_details_start.py [写真の置き場]
直す前の版で落ちることを確かめるときは、環境変数 UNICREW_SCREEN にその版の out を渡す。
"""
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from verify_browser_quote import TEST as PAGES
from verify_chat_recovery import BRIDGE, INBOX, RUN, URL, expect, route, seed, sync_playwright

# CSS の大きさと拡大率。上の3つは広い画面、最後は会話に重ねて出す狭い画面。
SIZES = [(2575, 1407, 1.5), (1920, 1040, 1), (1536, 832, 1.25), (1100, 700, 1.5)]
MOCK = """
      switch (cmd) {
        """ + INBOX + """
        case "resource_snapshot": window.resources = (window.resources ?? 0) + 1; return {cpu_percent:24,memory_percent:52,free_bytes:null};
        case "cli_profiles": return [];
        case "workspace_change_list": throw "NOT_A_REPO";
"""
ROWS = ["pulls", "issues", "usage"]
MEASURE = """() => {
  const box = e => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? [r.left, r.top, r.right, r.bottom] : null; };
  const kind = e => e.dataset.githubEntry ?? "usage";
  const entries = root => root ? [...root.querySelectorAll("[data-github-entry],button[data-usage-open]")].filter(e => box(e)) : [];
  const card = document.querySelector("[data-thread-details-card]");
  const reach = e => { const [l, t, r, b] = box(e), hit = document.elementFromPoint((l + r) / 2, (t + b) / 2); return !!hit && (e === hit || e.contains(hit)); };
  const shown = [...document.querySelectorAll("[data-boss-composer]")].find(e => box(e));
  return {
    left: entries(document.querySelector(".crew-list")).map(kind), rows: entries(card).map(kind), blocked: entries(card).filter(e => !reach(e)).map(kind),
    card: box(card), main: box(document.querySelector(".crew-main")), side: box(document.querySelector(".unicrew-side")),
    header: box(document.querySelector(".crew-header")), field: box(shown?.closest("[data-chat-composer]") ?? shown),
    open: document.querySelector("[data-toggle-details]")?.getAttribute("aria-expanded"),
  };
}"""


# カードが出た・消えた瞬間を、描かれる前の分まで全部残す
WATCH = """window.cardSeen = [];
new MutationObserver(() => {
  const shown = !!document.querySelector("[data-thread-details-card]");
  if (shown !== (window.cardSeen.at(-1) ?? false)) window.cardSeen.push(shown);
}).observe(document, { childList: true, subtree: true });"""


def apart(a, b, gap=0):
    return a[2] + gap <= b[0] or b[2] + gap <= a[0] or a[3] + gap <= b[1] or b[3] + gap <= a[1]


def start(browser, size, lang="ja", settings=None, pages=""):
    width, height, scale = size
    data, run = seed(lang, None)
    # 古い会話は左の一覧で畳まれるので、2本とも今日の会話にする
    now = int(time.time() * 1000)
    project = json.loads(data["unicrew.projects.v1"])[0]
    for back, office in enumerate(project["conversations"]):
        office.update(createdAt=now - 60_000 * (back + 2), updatedAt=now - 60_000 * (back + 1))
        data[RUN + office["id"]] = json.dumps(dict(run, officeId=office["id"], log=[dict(line, at=now - 50_000) for line in run["log"]]))
    data["unicrew.projects.v1"] = json.dumps([project])
    data["unicrew.offices.v1"] = json.dumps(project["conversations"])
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", **(settings or {})))
    ctx = browser.new_context(locale=lang, viewport=dict(width=width, height=height), device_scale_factor=scale, service_workers="block")
    ctx.route("**/*", route)
    ctx.add_init_script(BRIDGE.replace("DATA", json.dumps(data)).replace("switch (cmd) {", MOCK.replace("switch (cmd) {", "switch (cmd) {" + pages, 1)) + WATCH)
    ctx.set_default_timeout(6000)
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.goto(URL)
    ready(page)
    return ctx, page


def ready(page):
    page.locator("[data-boss-composer]:visible").first.wait_for()
    page.wait_for_timeout(250)


def visit(page, name):
    page.locator(".crew-list-item:visible").filter(has=page.get_by_text(name, exact=True)).first.click()
    page.locator(".crew-breadcrumb", has_text=name).first.wait_for()
    page.wait_for_timeout(150)


def fits(page, size, label):
    """カードの3行が全部押せて、入力欄・見出し・右の欄のどれにも重ならない。"""
    now = page.evaluate(MEASURE)
    assert now["left"] == [], (label, "左の一覧に残っている", now["left"])
    assert now["rows"] == ROWS and now["blocked"] == [], (label, now["rows"], now["blocked"])
    card, main = now["card"], now["main"]
    assert card[0] >= main[0] and card[2] <= main[2] + 1 and card[3] <= size[1] + 1, (label, card, main)
    assert card[0] > (main[0] + main[2]) / 2, (label, "右上に無い", card)
    assert now["header"][3] <= card[1] + 1, (label, "見出しに重なる", now["header"], card)
    return now


def wide(browser, size, shots):
    ctx, page = start(browser, size)
    name = f"{size[0]}x{size[1]}"
    toggle = page.locator("[data-toggle-details]:visible").first
    card = page.locator("[data-thread-details-card]")
    now = fits(page, size, "最初")
    assert page.evaluate("cardSeen") == [True], ("出たり消えたりした", page.evaluate("cardSeen"))
    assert apart(now["card"], now["field"]), ("入力欄に重なる", now)
    expect(page.locator("[data-boss-composer]:visible").first).to_be_focused()
    if shots:
        page.screenshot(path=str(shots / f"start-{name}.png"), animations="disabled")
    visit(page, "Second")
    fits(page, size, "会話を替えた後")
    toggle.click()
    expect(card).to_have_count(0)
    assert page.evaluate(MEASURE)["left"] == []
    if shots:
        page.screenshot(path=str(shots / f"closed-{name}.png"), animations="disabled")
    visit(page, "First")
    expect(card).to_have_count(0)
    for _ in range(2):
        page.reload()
        ready(page)
        expect(card).to_have_count(0)
    visit(page, "Second")
    expect(card).to_have_count(0)
    toggle.click()
    expect(card).to_be_focused()
    visit(page, "First")
    fits(page, size, "開き直した後")
    page.reload()
    ready(page)
    fits(page, size, "開き直して起動した後")
    # 資料の欄は隣に並ぶか（広いとき）、会話に重なって出る。閉じたらカードも元どおり押せる。
    page.locator("[data-toggle-side]:visible").first.click()
    side = page.locator(".unicrew-side")
    expect(side).to_be_visible()
    page.wait_for_timeout(300)
    overlay = side.get_attribute("data-overlay") == "true"
    if not overlay:
        now = fits(page, size, "資料の欄と並べた")
        assert apart(now["card"], now["side"]), ("資料の欄に重なる", now)
        assert apart(now["card"], now["field"]) and apart(now["side"], now["field"]), ("入力欄に重なる", now)
        assert page.locator("[data-side-tab]").first.evaluate("e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}")
        if shots:
            page.screenshot(path=str(shots / f"side-{name}.png"), animations="disabled")
    page.locator("[data-close-side]:visible" if overlay else "[data-toggle-side]:visible").first.click()
    page.wait_for_timeout(300)
    fits(page, size, "資料の欄を閉じた後")
    assert not page.errors and not page.evaluate("sent.length"), page.errors
    ctx.close()
    return f"UI_DETAILS_START {name} 最初から・会話・再起動・資料の欄 OK"


def narrow(browser, size, shots):
    ctx, page = start(browser, size)
    card = page.locator("[data-thread-details-card]")
    expect(card).to_have_count(0)
    assert page.evaluate(MEASURE)["left"] == []
    page.locator("[data-toggle-details]:visible").first.click()
    fits(page, size, "押した後")
    if shots:
        page.screenshot(path=str(shots / f"pressed-{size[0]}x{size[1]}.png"), animations="disabled")
    page.keyboard.press("Escape")
    expect(card).to_have_count(0)
    page.locator("[data-toggle-details]:visible").first.click()
    visit(page, "Second")
    expect(card).to_have_count(0)
    assert page.evaluate("Object.keys(localStorage).filter(k=>k.includes('detailsCard')).length") == 0, "重ねて出した分は覚えない"
    # 窓を広げたら、閉じた覚えが無いので横に出る。狭めたら会話に重ねたままにしない。
    page.set_viewport_size(dict(width=1536, height=832))
    expect(card).to_have_count(1)
    page.set_viewport_size(dict(width=size[0], height=size[1]))
    expect(card).to_have_count(0)
    assert not page.errors, page.errors
    ctx.close()
    return f"UI_DETAILS_START {size[0]}x{size[1]} 狭い画面は押して出す OK"


def beside(browser, shots):
    """会話の幅の設定・内蔵ブラウザー・文字の大きさを替えても、カードが会話や入力欄を隠さない。"""
    for column in ("wide", "full"):
        for size in SIZES[:3]:
            ctx, page = start(browser, size, settings=dict(chatWidth=column))
            now = fits(page, size, column)
            assert apart(now["card"], now["field"]), (column, size, now)
            ctx.close()
    for size in SIZES[:3]:
        ctx, page = start(browser, size, pages=PAGES)
        page.locator("[data-toggle-web]:visible").first.click()
        address = page.locator("[data-web-address]:visible").first
        address.wait_for()
        page.wait_for_timeout(300)
        now, bar = page.evaluate(MEASURE), address.bounding_box()
        assert apart(now["field"], (bar["x"], bar["y"], bar["x"] + bar["width"], bar["y"] + bar["height"])), (size, now, bar)
        # 残った幅で横に置けるときは出したまま、置けないときは引っ込める。閉じたことにはしない。
        assert now["card"] is None or (apart(now["card"], now["field"]) and now["card"][2] <= bar["x"]), (size, now, bar)
        if shots:
            page.screenshot(path=str(shots / f"browser-{size[0]}.png"), animations="disabled")
        page.locator("[data-toggle-web]:visible").first.click()
        page.locator("[data-web-address]:visible").first.wait_for(state="hidden")
        page.wait_for_timeout(300)
        fits(page, size, "ブラウザーを閉じた後")
        ctx.close()
    return "UI_DETAILS_START 会話の幅・内蔵ブラウザー OK"


def middle(browser):
    """左の一覧を引くと横に置けなくなる幅でも、起動のときに一瞬だけ会話へ重なって出ない。"""
    for width in (1150, 1280, 1340):
        ctx, page = start(browser, (width, 800, 1))
        assert page.evaluate("cardSeen") == [] and not page.evaluate("window.resources"), (width, page.evaluate("[cardSeen,window.resources]"))
        page.set_viewport_size(dict(width=1500, height=800))
        page.locator("[data-thread-details-card]").wait_for()
        page.set_viewport_size(dict(width=width, height=800))
        expect(page.locator("[data-thread-details-card]")).to_have_count(0)
        assert page.evaluate("cardSeen") == [True, False], (width, page.evaluate("cardSeen"))
        ctx.close()
    return "UI_DETAILS_START 中くらいの窓 出してすぐ消えることなし OK"


def hidden(browser):
    for key, gone in (("chatHidePulls", "pulls"), ("chatHideIssues", "issues"), ("chatHideUsage", "usage")):
        ctx, page = start(browser, SIZES[1], settings={key: True})
        now = page.evaluate(MEASURE)
        assert now["left"] == [] and now["rows"] == [r for r in ROWS if r != gone], (key, now)
        ctx.close()
    return "UI_DETAILS_START 隠す設定 OK"


def run(job):
    engine, task = job
    with sync_playwright() as p:
        browser = getattr(p, engine).launch()
        try:
            return engine + " " + task(browser)
        finally:
            browser.close()


if __name__ == "__main__":
    shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    jobs = []
    for engine in ("chromium", "webkit"):
        keep = shots if engine == "chromium" else None
        jobs += [(engine, lambda b, s=s, k=keep: wide(b, s, k)) for s in SIZES[:3]]
        jobs += [(engine, lambda b, k=keep: narrow(b, SIZES[3], k)), (engine, lambda b, k=keep: beside(b, k)), (engine, middle), (engine, hidden)]
    with ThreadPoolExecutor(7) as pool:
        for line in pool.map(run, jobs):
            print(line, flush=True)
