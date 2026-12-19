"""報告の確認画面から送られる内容を手元で調べる。実際の窓口にはつながない。"""
from verify_chat_recovery import VERSION
from verify_workspace_tools import OUT, sync_playwright, verify


def exercise(page, use):
    page.evaluate("""() => {
        window.reports = [];
        window.fetch = async (url, options) => {
            reports.push({url,data:JSON.parse(options.body),credentials:options.credentials});
            return new Response('{"ok":true}');
        };
    }""")
    args = dict(summary="Preview does not open", details="Click the open button", includeFailure=True)
    use("feedback", args, False, False)
    use("thread_read", {"thread": "invalid"}, False, False)
    use("feedback", args, False, rating="bad")
    assert page.evaluate("reports.length") == 0
    use("feedback", args, rating="neutral")
    reports = page.evaluate("reports")
    assert len(reports) == 1
    report = reports[0]
    assert report["url"] == "https://drop.uni-core.jp/api/unicrew-feedback" and report["credentials"] == "omit"
    data = report["data"]
    assert sorted(data.keys()) == ["app_version", "improvement", "rating"]
    assert data["rating"] == "neutral" and data["app_version"] == VERSION
    assert "thread_read" in data["improvement"] and "invalid" not in data["improvement"]
    use("feedback", args, False, False)
    assert page.evaluate("reports.length") == 1


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                verify(browser, lang, width, exercise, settings={"feedbackTools": True})
        browser.close()
