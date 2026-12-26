"""公開ページと点検UIを合成し、外部通信や既存タブを使わずに確認する。リポジトリ直下で実行。"""
import json
import os
import re
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

BUILD = """
const result = require("esbuild").buildSync({
  stdin: { contents: process.argv[1], loader: 'tsx', resolveDir: process.cwd() },
  write: false, bundle: true, outdir: 'memory', jsx: 'automatic', minify: true,
  define: { 'process.env.NODE_ENV': '"production"' }
});
console.log(JSON.stringify(Object.fromEntries(result.outputFiles.map(f=>[f.path.split('.').at(-1),f.text]))))
"""
ENTRY = """
import {createRoot} from "react-dom/client";
import {SiteInspectionPanel} from "@/components/site-inspection";
import {InspectionHistorySettings} from "@/components/site-inspection/InspectionHistorySettings";
import {makeInspectionResult} from "@/lib/site-inspection";
import {completedPeriod} from "@/lib/marketing-research";
const scope={jobId:crypto.randomUUID(),profileId:"public",expiresAt:Date.now()+60000,site:"https://example.org"};
const inspect=async(request,signal)=>{
  const raw=await window.syntheticRead(request);
  return signal.aborted?{ok:false,reason:"cancelled"}:makeInspectionResult(request,raw);
};
window.readCount=0;
const googleReader=target=>async request=>{
  window.readCount++;
  const now=Date.now();
  return {ok:true, source:"connected", observedAt:now, provider:request.provider, timeZone:target.timeZone,
    period:completedPeriod(request.days,now,target.timeZone),totals:{sessions:48,keyEvents:2}};
};
createRoot(document.getElementById("app")).render(sessionStorage.getItem("history-only") ? <InspectionHistorySettings /> :
  <SiteInspectionPanel scope={scope} checkPermission={()=>true} googleReader={googleReader}
  comparisonScopes={[{...scope, site:"https://other.example"}]} inspect={inspect} />);
"""
SHELL = """<!doctype html><meta charset="utf-8"><style>
body {margin:0;font-family:"Segoe UI",sans-serif}
#app {display:flex;flex-direction:column;height:100dvh}
</style><div id="app"></div>"""
PRIVATE_MARK = "synthetic-value-for-leak-check"
TARGET = "https://example.org/"
OTHER = "https://other.example/"
LOGIN = TARGET + "protected"
UI = "https://panel.example/"
COLLECT = Path("lib/site-inspection/collect.js").read_text(encoding="utf-8")


def main():
    bundle = json.loads(subprocess.check_output(["node", "-e", BUILD, ENTRY], encoding="utf-8"))
    blocked, read, errors = [], [], []
    pages = {
        UI: SHELL,
        TARGET: "<!doctype html><title>" + PRIVATE_MARK + "</title><h1>製品紹介</h1><a href='#missing'>仮リンク</a>"
                "<p>毎日の作業をひとつにまとめて、チームの作業状況を確認できます。使い方を紹介します。</p>"
                "<input value='" + PRIVATE_MARK + "'><button>問い合わせ</button>",
        OTHER: "<!doctype html><title>サービス</title><h1>料金・導入事例</h1><a href='/start'>無料で始める</a>",
        LOGIN: "<!doctype html><input type='password' value='" + PRIVATE_MARK + "'>",
    }

    def fixture(route):
        if route.request.url not in pages or route.request.method != "GET":
            blocked.append(route.request.method)
            route.abort()
        else:
            route.fulfill(content_type="text/html; charset=utf-8", body=pages[route.request.url])

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            context = browser.new_context(viewport={"width": 370, "height": 720}, service_workers="block")
            context.route("**/*", fixture)
            web = context.new_page()
            panel = context.new_page()
            panel.on("pageerror", lambda _: errors.append("panel"))
            panel.set_default_timeout(5000)

            def sample(url):
                web.goto(url, timeout=5000)
                data = web.evaluate("(" + COLLECT + ")", [url])
                assert PRIVATE_MARK not in json.dumps(data)
                return data

            samples = {url: sample(url) for url in (TARGET, OTHER, LOGIN)}

            def collect(request):
                assert request["readOnly"] and request["mode"] == "public"
                assert request["url"] in samples
                read.append(request["url"])
                return samples[request["url"]]

            panel.expose_function("syntheticRead", collect)
            panel.goto(UI)
            panel.evaluate("localStorage.setItem('unicrew.locale','ja')")
            panel.add_style_tag(content=bundle["css"])
            panel.add_script_tag(content=bundle["js"])

            def check_layout(name):
                visible = panel.locator(".uci-inspection")
                assert visible.evaluate("(el) => el.scrollWidth <= el.clientWidth+1"), name
                if os.getenv("INSPECTION_UI_CAPTURE"):
                    panel.screenshot(path=Path(os.environ["INSPECTION_UI_CAPTURE"]) / (name + ".png"))

            def button(name):
                return panel.get_by_role("button", name=name)

            def go(name):
                button(name).click()

            expect(button("点検を始める")).to_be_enabled()
            check_layout("initial")
            public = panel.get_by_role("textbox").first
            public.fill(TARGET + "\n" + OTHER)
            expect(button("点検を始める")).to_be_disabled()
            assert not read
            public.fill(TARGET)
            go("点検を始める")
            expect(panel.get_by_text("仮リンクかページ内の参照切れ", exact=False)).to_be_visible()
            check_layout("first")
            pages[TARGET] = pages[TARGET].replace("href='#missing'", "href='/details'")
            samples[TARGET] = sample(TARGET)
            go("点検を始める")
            go("前回との差")
            expect(panel.get_by_text("今回見つからなかった項目 · 1")).to_be_visible()
            check_layout("changes")
            go("改善案と下書き")
            go("1ページを読み比較に追加")
            expect(panel.get_by_text("比較先の1件中1件", exact=False)).to_be_visible()
            check_layout("comparison")
            panel.locator("summary").filter(has_text="本人の解析・広告の集計").click()
            get_report = button("許可済みの集計を1回読む")
            expect(panel.get_by_text("pipx install analytics-mcp", exact=True)).to_be_visible()
            panel.get_by_text("Google の認証と利用枠について", exact=True).click()
            expect(panel.get_by_text("新たな ADC ログイン", exact=False)).to_be_visible()
            expect(panel.get_by_text("確認は90秒以内", exact=False)).to_be_visible()
            expect(get_report).to_be_disabled()
            panel.get_by_label("GA4 プロパティID").fill("5554165")
            panel.get_by_label("対象の時間帯").fill("Asia/Tokyo")
            panel.get_by_label("対象の閲覧許可").check()
            expect(get_report).to_be_enabled()
            assert panel.evaluate("window.readCount") == 0
            get_report.scroll_into_view_if_needed()
            for width in (320, 375, 720):
                panel.set_viewport_size({"width": width, "height": 720})
                check_layout("google-" + str(width))
            get_report.click()
            expect(get_report).to_be_disabled()
            expect(panel.get_by_text("セッション　48", exact=True)).to_be_visible()
            panel.get_by_label("情報源").select_option("google-ads")
            expect(panel.get_by_text("pipx install google-ads-mcp", exact=True)).to_be_visible()
            expect(panel.get_by_label("Google 広告の顧客ID")).to_have_value("")
            panel.get_by_label("情報源").select_option("meta-ads")
            expect(get_report).to_have_count(0)
            assert panel.evaluate("window.readCount") == 1
            assert "5554165" not in panel.evaluate("JSON.stringify(localStorage)")
            panel.locator("summary").filter(has_text="本人の解析・広告の集計").click()
            panel.set_viewport_size({"width": 370, "height": 720})
            panel.get_by_label("下書きの種類").select_option("ad")
            go("下書きを作る")
            expect(panel.get_by_label("施策の下書き")).to_have_value(re.compile("広告案"))
            check_layout("draft")
            panel.set_viewport_size({"width": 720, "height": 720})
            check_layout("wide")
            public.fill(LOGIN)
            go("点検を始める")
            expect(panel.get_by_text("ログイン画面または保護された入力欄", exact=False)).to_be_visible()
            expect(button("改善案と下書き")).to_be_disabled()
            assert read == [TARGET, TARGET, OTHER, LOGIN]
            assert PRIVATE_MARK not in panel.evaluate("JSON.stringify(localStorage)+document.body.innerText")
            panel.evaluate("localStorage.setItem('unicrew.locale','en')")
            panel.reload()
            panel.add_style_tag(content=bundle["css"])
            panel.add_script_tag(content=bundle["js"])
            panel.get_by_label("Public URLs to check").fill(TARGET)
            expect(panel.get_by_text("History for this job", exact=False)).to_have_count(0)
            go("Start inspection")
            go("Ideas and drafts")
            panel.locator("summary").filter(has_text="Your analytics and ad totals").click()
            panel.get_by_text("Google sign-in and quota", exact=True).click()
            expect(panel.get_by_text("Signing in to ADC again", exact=False)).to_be_visible()
            panel.get_by_label("Source", exact=True).select_option("google-ads")
            expect(panel.get_by_text("pipx install google-ads-mcp", exact=True)).to_be_visible()
            for width in (320, 375, 720):
                panel.set_viewport_size({"width": width, "height": 720})
                panel.get_by_text("Google sign-in and quota", exact=True).scroll_into_view_if_needed()
                check_layout("google-en-" + str(width))
            assert panel.evaluate("window.readCount") == 0 and read == [TARGET, TARGET, OTHER, LOGIN, TARGET]
            panel.evaluate("sessionStorage.setItem('history-only','1')")
            for lang in ("en", "ja"):
                ja = lang == "ja"
                panel.evaluate("locale => localStorage.setItem('unicrew.locale',locale)", lang)
                panel.reload()
                panel.add_style_tag(content=bundle["css"])
                panel.add_script_tag(content=bundle["js"])
                expect(panel.get_by_text(OTHER, exact=True)).to_have_count(0)
                go("履歴を見る" if ja else "View history")
                rows = panel.locator(".uci-archive article")
                expect(rows).to_have_count(5)
                expect(panel.get_by_text(OTHER, exact=True)).to_be_visible()
                expect(panel.locator(".uci-archive a")).to_have_count(0)
                rows.first.locator("summary").click()
                expect(rows.first.get_by_text("大見出し" if ja else "Main headings", exact=False)).to_be_visible()
                for width in (320, 375, 720):
                    panel.set_viewport_size({"width": width, "height": 720})
                    check_layout(f"history-{lang}-{width}")
                go("すべて消す" if ja else "Delete all")
                go("戻る" if ja else "Cancel")
                expect(rows).to_have_count(5)
            rows.filter(has_text=OTHER).get_by_role("button", name="この1件を消す").click()
            go("確認して消す")
            expect(rows).to_have_count(4)
            expect(panel.get_by_text(OTHER, exact=True)).to_have_count(0)
            go("すべて消す")
            go("確認して消す")
            expect(rows).to_have_count(0)
            assert panel.evaluate("localStorage.getItem('unicrew.site-inspection.v1')") == "[]"
            assert panel.evaluate("localStorage.getItem('unicrew.locale')") == "ja"
            assert read == [TARGET, TARGET, OTHER, LOGIN, TARGET]
            assert not errors and not blocked, (errors, blocked)
            print("OK: 18 layouts, history after reload, 5 local reads, 1 simulated aggregate, 0 outbound requests, 0 leaked markers, 0 page errors")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
