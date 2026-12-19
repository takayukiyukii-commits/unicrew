"""端末の候補から選択、静止画の確認、終了まで。Android SDK の外側だけを模擬する。"""
import json
from verify_workspace_tools import OUT, sync_playwright, verify

COMMANDS = """
        case "android_preview": {
          const {op,name,session,version}=args.request;
          window.androidCalls ??= [];
          window.androidCalls.push(op);
          if(op==="list") return {devices:["Test_Device"], current:window.device ?? null};
          if(op==="open"){
            if(window.device||name!=="Test_Device")throw Error("invalid name");
            window.device={name,session:"uc345abd",version:0};
            return {devices:[],current:window.device};
          }
          if(!window.device||session!==window.device.session||version!==window.device.version)throw "ANDROID_CHANGED";
          if(op==="close"){window.device=null;return {devices:[],current:null};}
          if(op==="capture"){
            const view=document.createElement("canvas");view.width=245;view.height=480;
            const ctx=view.getContext("2d");
            ctx.fillStyle="#124426";ctx.fillRect(0,0,245,480);
            return {devices:[],current:window.device,picture:view.toDataURL("image/jpeg").split(",")[1]};
          }
          throw Error("unexpected Android request");
        }
"""


def device(page, use):
    ask = {"name": "Test_Device"}
    use("device_open", ask, False, False)
    use("device_list", {}, False)
    use("device_open", ask, False, False)
    assert json.loads(use("device_list", {}))["devices"] == ["Test_Device"]
    use("device_open", ask, False)
    assert not page.evaluate("androidCalls.includes('open')")
    reply = use("device_open", ask)
    assert "uc345abd" not in reply
    key = {"device": json.loads(reply)["device"]}
    use("device_screenshot", key, False)
    assert not page.evaluate("androidCalls.includes('capture')")
    use("device_screenshot", key, False, pages=2)
    image = use("device_screenshot", key, pages=2)
    result = json.loads(image.split("\n", 1)[1])
    assert result["mime"] == "image/jpeg" and result["data"].startswith("/9j/")
    assert json.loads(result["text"]) == {"name": "Test_Device", "width": 245, "height": 480}
    use("device_close", {"device": "uc345abd"}, False, False)
    use("device_close", key, False)
    assert not page.evaluate("androidCalls.includes('close')")
    assert json.loads(use("device_close", key))["shutdownRequested"]
    use("device_close", key, False, False)
    assert page.evaluate("androidCalls.filter(op=>op==='close').length===1 && device===null")


if __name__ == "__main__":
    if not (OUT / "index.html").is_file():
        raise SystemExit("先に画面をビルドしてください。")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        for lang in ("ja", "en"):
            for width in (1360, 420):
                verify(browser, lang, width, device, COMMANDS, settings={"androidPreview": True, "androidProposals": True})
        browser.close()
