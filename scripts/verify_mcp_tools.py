"""MCP 接続先を確認する画面と保存・競合処理を試す。実行ファイルとネットワークには接続しない。"""
import json
from verify_workspace_tools import OUT, sync_playwright, verify

COMMANDS = """
        case "agent_mcp_names":
          return {canAdd:true,partial:false,entries:{docs:{user:true,project:false,disabledInCli:false}}};
        case "plugin:dialog|open":return "C:/Apps/approved.exe";
"""


def exercise(page, use):
    def read():
        raw = use("mcp_servers_read", {})
        assert "approved.exe" not in raw and "example.test" not in raw and "D:/fixture" not in raw
        return {v["name"]: v for v in json.loads(raw)["servers"]}

    def change(data, ok=True, review=True, pages=1):
        raw = use("mcp_server_update", data, ok, review, pages=pages)
        assert "approved.exe" not in raw and "example.test" not in raw
        return json.loads(raw) if ok else None

    shared = dict(name="uc-all-test", scope="shared")
    add = dict(scope="shared", name="test", operation="add", kind="http", url="https://example.test/mcp")
    change(add, False, False)
    assert read()["docs"]["origin"] == "cli"
    change(add, False)
    assert "uc-all-test" not in read()
    change(dict(add, url="https://example.test/?key=none"), False, False)
    read()
    assert not change(add)["enabledHere"]
    change(dict(shared, operation="enable"), False, False)
    assert not read()[shared["name"]]["enabled"]
    assert change(dict(shared, operation="enable"))["enabledHere"]
    assert read()[shared["name"]]["enabled"]
    assert not change(dict(shared, scope="chat", operation="disable"))["enabledHere"]
    detail = read()[shared["name"]]
    assert not detail["enabled"] and detail["shared"] and detail["chat"] == "off" and not detail["conflict"]
    assert change(dict(shared, scope="chat", operation="inherit"))["enabledHere"]
    read()
    assert not change(dict(shared, scope="project", operation="disable"))["enabledHere"]
    assert read()[shared["name"]]["projectOverride"]
    assert change(dict(shared, scope="project", operation="inherit"))["enabledHere"]
    read()
    assert not change(dict(shared, operation="replace", kind="stdio"), pages=2)["enabledHere"]
    assert read()[shared["name"]]["transport"] == "stdio"
    change(dict(shared, operation="remove"))
    assert shared["name"] not in read()
    change(dict(scope="project", name="docs", operation="disable"))
    assert read()["docs"]["effective"] == "off"
    change(dict(scope="chat", name="docs", operation="enable"))
    doc = read()["docs"]
    assert doc["effective"] == "cli" and doc["chat"] == "cli" and doc["project"] == "off"
    change(dict(scope="chat", name="docs", operation="inherit"))
    assert read()["docs"]["effective"] == "off"
    change(dict(scope="project", name="docs", operation="inherit"))
    assert read()["docs"]["effective"] == "cli"
    assert page.evaluate("calls.filter(x=>x.cmd==='agent_send').length===1")


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                verify(browser, lang, width, exercise, COMMANDS, settings={"mcpTools": True})
        browser.close()
