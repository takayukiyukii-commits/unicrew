"""実際の画面や音声は取らず、選んだ窓・合図・切り取りの範囲を配布画面で確かめる。"""
import json
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

FIXTURE = """
window.captureSounds=[];
window.eventsSeen=[];
window.surface='monitor';
window.requests=[];
window.ends=0;
document.addEventListener('animationstart',e=>{
  if(e.animationName.startsWith('capture-'))window.eventsSeen.push(e.animationName);
});
window.AudioContext=class {
  currentTime=1;
  state='running';
  createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}}}}
  createOscillator(){return {
    frequency:{setValueAtTime:v=>captureSounds.push(v),exponentialRampToValueAtTime(){}},
    connect(){return {connect(){}}},start(){},stop(){this.onended?.()}
  }}
  async close(){}
};
Object.defineProperty(navigator,'mediaDevices',{value:{async getDisplayMedia(options){
  requests.push(options);
  const canvas=document.createElement('canvas');
  canvas.width=320;canvas.height=200;
  const ctx=canvas.getContext('2d');
  function draw(){
    ctx.fillStyle='#dd1122';ctx.fillRect(0,0,320,200);
    ctx.fillStyle='#2277bb';ctx.fillRect(160,0,160,200);
  }
  draw();
  const stream=canvas.captureStream(12);
  const timer=setInterval(draw,60);
  const track=stream.getVideoTracks()[0];
  const getter=track.getSettings.bind(track);
  track.getSettings=()=>({...getter(),displaySurface:surface});
  const stop=track.stop.bind(track);
  track.stop=()=>{clearInterval(timer);ends++;stop()};
  return stream;
}}});
"""


def verify(browser, lang, width, reduced):
    data, _ = seed(lang, None)
    data["unicrew.sendAnonymousUsage"] = "0"
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", windowCapture=True,
        windowCaptureSound=True, windowCaptureTone="shutter", windowCaptureFlash=True, windowCaptureMotion=True,
        appearance=dict(motion="reduce" if reduced and lang=="ja" else "normal")))
    bridge = BRIDGE.replace("DATA",json.dumps(data))
    with browser.new_context(locale=lang, viewport={"width":width,"height":915}, service_workers="block",
                             reduced_motion="reduce" if reduced and lang=="en" else "no-preference") as ctx:
        errors = []
        ctx.route("**/*", route)
        ctx.add_init_script(FIXTURE+bridge)
        page = ctx.new_page()
        page.set_default_timeout(12500)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        draft = page.locator("[data-boss-composer]:visible").first
        draft.fill("Keep draft")
        draft.press("Control+Shift+e")
        page.wait_for_function("ends===1")
        expect(page.locator("[data-window-crop]")).to_have_count(0)
        assert page.evaluate("requests.length===1&&!requests[0].audio&&!captureSounds.length&&requests[0].monitorTypeSurfaces==='exclude'")
        page.evaluate("window.surface='window'")
        page.locator("[data-capture]:visible").first.click()
        crop = page.locator("[data-window-crop]")
        crop.wait_for()
        assert page.evaluate("ends===2&&requests.length===2&&captureSounds.join()==='1400,1100'")
        if reduced:
            assert not page.evaluate("eventsSeen.length")
            assert crop.locator("[data-capture-motion]").evaluate("""n=>getComputedStyle(n).animationName==='none'
                &&getComputedStyle(n,'::after').animationName==='none'""")
        else:
            page.wait_for_function("eventsSeen.includes('capture-move')&&eventsSeen.includes('capture-border')")
        crop.locator("summary").click()
        left = crop.get_by_role("slider").first
        left.evaluate("""s=>{
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(s,'160');
          s.dispatchEvent(new Event('input',{bubbles:true}));
        }""")
        expect(crop).to_contain_text("160 × 200")
        crop.get_by_role("button").last.click()
        image = page.locator('dialog[open] img[alt="window-1.png"]')
        image.wait_for()
        assert image.evaluate("""async n=>{
          await n.decode();
          const c=document.createElement('canvas');
          c.width=n.naturalWidth;c.height=n.naturalHeight;
          const g=c.getContext('2d');g.drawImage(n,0,0);
          const p=g.getImageData(0,0,c.width,c.height).data;
          return c.width===160&&c.height===200&&p.every((v,i)=>v===[34,119,187,255][i%4]);
        }""")
        assert page.evaluate("!sent.length&&!JSON.stringify(localStorage).includes('data:image/png')")
        expect(page.locator("[data-attach-submit]")).to_be_enabled()
        page.keyboard.press("Escape")
        assert draft.input_value()=="Keep draft"
        assert page.evaluate("!sent.length&&ends===requests.length")
        assert not errors,errors
        print(lang,width,"reduced" if reduced else "feedback","OK",flush=True)


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(headless=True)
        for language in ("ja","en"):
            for size in (1360,420):
                for reduced in (False,True):
                    verify(browser,language,size,reduced)
        browser.close()
