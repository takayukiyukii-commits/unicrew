"""試験用：端末のページを本物のブラウザ（Edge・画面なし）で開き、標準入力の 1 行＝1 つの命令で動かす。

使い方:  python browser.py <ページの URL>
  wait <phase|notice|head|lines|control|last> <値>   … body の data-* がその値になるまで待つ（head は「以上」。10 秒で時間切れ）
  key                 … このページが作った端末の公開鍵と番号
  click <id> / fill <id> <文> / text <id>（文と、見えているか）
  shot <ファイル> / status / quit
標準出力の 1 行＝1 つの JSON。errors＝ページの中で起きたエラー（読み込めなかった部品・CSP の違反を含む）。

ブラウザは使い捨ての入れ物（保存領域は毎回空）で開く。利用者のブラウザ・その設定には触れない。
要るもの：python の playwright と、この PC の Microsoft Edge。
"""
import json
import sys

from playwright.sync_api import TimeoutError as Timeout
from playwright.sync_api import sync_playwright

KEYS = ("phase", "notice", "head", "lines", "control", "last", "device", "devicePublic")


def main() -> None:
    url = sys.argv[1]
    errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        page = browser.new_context(locale="ja-JP", viewport={"width": 390, "height": 844}).new_page()
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.on("console", lambda m: errors.append(f"console: {m.text}") if m.type == "error" else None)
        page.on("requestfailed", lambda r: errors.append(f"requestfailed: {r.url.split('?')[0]}"))
        page.goto(url)

        def status() -> dict:
            data = page.evaluate("() => ({ ...document.body.dataset })")
            return {k: data.get(k, "") for k in KEYS} | {"errors": list(errors)}

        def say(o: dict) -> None:
            sys.stdout.write(json.dumps(o, ensure_ascii=False) + "\n")
            sys.stdout.flush()

        for raw in sys.stdin:
            op, _, rest = raw.strip().partition(" ")
            a, _, b = rest.partition(" ")
            try:
                if op == "wait":
                    test = "([k, v]) => k === 'head' ? Number(document.body.dataset.head ?? 0) >= Number(v) : (document.body.dataset[k] ?? '') === v"
                    try:
                        page.wait_for_function(test, arg=[a, b], timeout=10_000)
                        say({"ok": True, **status()})
                    except Timeout:
                        say({"ok": False, "timeout": rest, **status()})
                elif op == "key":
                    page.wait_for_function("() => !!document.body.dataset.devicePublic", timeout=10_000)
                    s = status()
                    say({"ok": True, "public": s["devicePublic"], "device": s["device"], "errors": s["errors"]})
                elif op == "click":
                    page.click(f"#{a}", timeout=5_000)
                    say({"ok": True})
                elif op == "fill":
                    page.fill(f"#{a}", b, timeout=5_000)
                    say({"ok": True})
                elif op == "text":
                    node = page.locator(f"#{a}")
                    say({"ok": True, "text": node.inner_text() if node.is_visible() else node.text_content(), "visible": node.is_visible()})
                elif op == "shot":
                    page.screenshot(path=rest, full_page=True)
                    say({"ok": True})
                elif op == "status":
                    say({"ok": True, **status()})
                elif op == "quit":
                    break
                else:
                    say({"ok": False, "why": "op"})
            except Exception as e:  # noqa: BLE001 — 試験の道具：何が起きたかをそのまま返す
                say({"ok": False, "why": type(e).__name__, "detail": str(e)[:300], **status()})
        browser.close()


if __name__ == "__main__":
    main()
