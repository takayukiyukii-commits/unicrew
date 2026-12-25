"""実際のマイクと有料サービスは使わず、録音の確認・読み上げ・短文の送信前後を調べる。"""
import json
from verify_chat_recovery import BRIDGE, RUN, URL, expect, route, seed, sync_playwright

SOUND = """
  window.direct = [];
  window.stopped = [];
  window.captured = 0;
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {value:async () => {
    const sound=new AudioContext();
    const tone=sound.createOscillator(), destination=sound.createMediaStreamDestination();
    tone.frequency.value=328;
    tone.connect(destination);
    tone.start();
    await sound.resume();
    window.captured++;
    return destination.stream;
  }});
"""
CALLS = """
      switch(cmd) {
        case "api_key_status": return "vault";
        case "api_stop": stopped.push(args.id); return true;
        case "api_once": {
          const r=args.request;
          direct.push({route:r.route, body:r.route==="openaiAudio"?atob(r.body).slice(0,4):r.body, ...(r.voice?{voice:r.voice}:{}), model:r.model});
          if(r.route==="openaiAudio")return {text:"Heard example"};
          if(r.route==="grokVoice") {
            if(r.body==="test stop")return new Promise(()=>{});
            return {audio:"UklGRkQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="};
          }
          if(r.route==="claudeText")throw "API_CANCELLED";
          if(r.route==="openaiText")return {text:"Test suggestion",input:12,output:3};
          throw "API_INVALID";
        }
"""

def verify(browser,lang,width):
    data,conversation=seed(lang,None)
    conversation['log'][0]['instruction']=True
    data[RUN+'demo']=json.dumps(conversation)
    data["unicrew.settings.v2"]=json.dumps(dict(authMode="subscription",readAloud=True))
    bridge=BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",CALLS)
    bridge=bridge.replace("&& self === top) {","&& self === top) {"+SOUND)
    with browser.new_context(locale=lang,viewport={"width":width,"height":840},service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(bridge)
        ctx.set_default_timeout(8000)
        page=ctx.new_page()
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(URL)
        box=page.locator("[data-boss-composer]:visible").first
        box.wait_for()
        page.keyboard.press("Control+,")
        page.locator(".settings-page-links:visible,.settings-mobile-page:visible").first.wait_for()
        mobile=page.locator(".settings-mobile-page:visible")
        if mobile.count():
            mobile.select_option("audio")
        else:
            page.locator(".settings-page-links:visible").get_by_role("button", name=
                "音声入力と読み上げ" if lang=="ja" else "Voice input & read aloud",exact=True).first.click()
        audio=page.locator("[data-audio-service]")
        reader=page.locator("[data-voice-service]")
        expect(audio).to_have_value("")
        expect(reader).to_have_value("")
        assert audio.locator("option").count()==7 and reader.locator("option").count()==4
        audio.select_option("routerScribe")
        page.locator('[data-api-registration="openrouter"]').wait_for()
        audio.select_option("openaiAudio")
        reader.select_option("grokVoice")
        page.locator("[data-voice-name]").select_option("luna")
        page.locator(".settings-overlay").get_by_role("button",name="閉じる" if lang=="ja" else "Close",exact=True).last.click()
        audio.wait_for(state="hidden")
        page.reload()
        box.wait_for()
        read=page.locator("[data-read-reply]").first
        read.evaluate("""b=>{
          const el=b.closest('[data-timeline-row]').querySelector('[data-agent-body]');
          el.insertAdjacentHTML('beforeend','<span style="display:none">hidden-value</span><code>code-value</code><details><summary>Heading</summary><p>inside-value</p></details>');
        }""")
        read.click()
        field=page.locator("[data-cloud-reader] textarea")
        expect(field).to_be_visible()
        assert "Reply from a test agent" in field.input_value()
        assert "-value" not in field.input_value()
        field.fill("x"*4001)
        expect(page.locator("[data-send-reading]")).to_be_disabled()
        page.locator("[data-close-reader]").click()
        assert not page.evaluate("direct")
        read.click()
        field.fill("test stop")
        page.locator("[data-send-reading]").click()
        page.wait_for_function("direct.length===1")
        page.locator("[data-close-reader]").click()
        page.wait_for_function("stopped.length===1")
        read.click()
        field.fill("Edited words")
        page.locator("[data-send-reading]").click()
        page.locator("[data-voice-player]").wait_for()
        page.locator("[data-close-reader]").click()
        assert page.evaluate("direct[1]")==dict(route="grokVoice",body="Edited words",model="Grok TTS",voice="luna")
        page.keyboard.press("Control+Shift+p")
        palette=page.locator("[data-command-palette] input")
        palette.fill("題を作り直す" if lang=="ja" else "Regenerate title")
        palette.press("Enter")
        writer=page.locator("[data-api-writer]")
        expect(writer).to_have_value("")
        writer.select_option("claudeText")
        prompt=page.locator("[data-short-preview]")
        prompt.fill("Checked words")
        page.locator("[data-suggest]").click()
        page.wait_for_function("direct.length===3")
        expect(writer).to_be_enabled()
        assert page.evaluate("direct[2]")==dict(route="claudeText",body="Checked words",model="claude-haiku-5-5")
        writer.select_option("openaiText")
        page.locator("[data-suggest]").click()
        expect(page.locator("[data-candidate]")).to_have_value("Test suggestion")
        assert page.evaluate("direct[3]")==dict(route="openaiText",body="Checked words",model="gpt-5.4-nano-2026-03-17")
        page.keyboard.press("Escape")
        writer.wait_for(state="hidden")
        assert "Test suggestion" not in page.evaluate("JSON.stringify(localStorage)")
        print(lang,width,"settings, edited playback, stop, two writers OK",flush=True)
        box.fill("Draft")
        for attempt in range(3):
            box.focus()
            page.keyboard.down("Shift")
            page.keyboard.down("AltRight")
            page.wait_for_function("(n)=>window.captured>n",arg=attempt)
            page.wait_for_timeout(850)
            page.keyboard.up("AltRight")
            page.keyboard.up("Shift")
            page.locator('[data-voice-review="send"] audio').wait_for()
            assert len(page.evaluate("direct"))==4+max(0,attempt-1)
            if not attempt:
                page.locator("[data-cancel-voice]").click()
                expect(box).to_have_value("Draft")
                continue
            page.locator("[data-confirm-voice]").click()
            result=page.locator('[data-voice-review="result"]')
            expect(result).to_contain_text("Heard example")
            assert page.evaluate("direct.at(-1)")==dict(route="openaiAudio",body="RIFF",model="gpt-transcribe")
            expect(box).to_have_value("Draft")
            result.locator("[data-confirm-voice]" if attempt==2 else "[data-cancel-voice]").click()
            result.wait_for(state="hidden")
        expect(box).to_have_value("Draft Heard example")
        assert len(page.evaluate("direct"))==6 and not page.evaluate("sent")
        assert not errors,errors
        print(lang,width,"audio, cancel, approved transcript, original draft OK",flush=True)

if __name__=="__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                verify(browser,language,size)
        browser.close()
