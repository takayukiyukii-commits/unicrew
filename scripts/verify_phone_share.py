"""静的な配布画面に架空の登録と中継だけを渡す。外部には接続しない。"""
import json
import sys
from pathlib import Path

from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

HOST = "0b7f0c55-7e0c-4a1e-9f0a-3f1f7f1c2a10"
DEVICE = "ZGV2aWNlLWZpbmdlcnByaW50LXNhbXBsZS0wMDAwMDE"
MOCK = """
        case "desktop_access": return {mode:signed?"kept":"required"};
        case "owner_link": {
          const r=args.request;
          window.calls.push(r.action);
          switch(r.action) {
            case "info": return {available:true,signed,kept:signed,host};
            case "poll":
              if (window.offline) throw "CONNECTION_OFFLINE";
              return {phase:"paired",host,kept:true,grants:[],limits:{remote:window.rule,outside:true,askOnly:false}};
            case "share":
              if (r.direct || r.tail || !r.scope) throw Error("wrong route");
              window.scope=r.scope;return {relay:true};
            case "stop":window.scope=null;return true;
            case "notifications":window.notifications=r.enabled;return true;
            case "signout":window.signed=false;return true;
            default:throw Error("unexpected action");
          }
        }
        case "remote_relay_status":return {scope:window.scope,active:!!window.scope,connected:window.ready,
          issue:window.failure,control:true,revision:1};
        case "remote_relay_owner_view":
          return {gen:window.gone||0,limits:{remote:true,control:true},enrollments:window.pending,devices:window.approved};
        case "remote_relay_approve": {
          const e=pending.find(p=>p.key===args.key);
          if(!e)throw Error("wrong enrollment");
          window.pending=pending.filter(p=>p!==e);
          if(args.allow)approved.push({id:e.device,access:e.access,online:true});
          window.answered.push(args);
          return true;
        }
        case "remote_relay_revoke":
          window.approved=approved.filter(d=>d.id!==args.device);window.gone=(window.gone||0)+1;
          return true;
        case "notify_work_done":window.notices.push(args);return true;
        case "set_keep_awake":return {active:true,supported:true};
"""


MEASURE=r"""root=>{
  const layout=[],unnamed=[];
  const visible=e=>e.checkVisibility({visibilityProperty:true}) && e.getBoundingClientRect().width>0 &&
    !e.closest("details:not([open]) > :not(summary)");
  const frame=root.getBoundingClientRect();
  if(root.scrollWidth>root.clientWidth+1||frame.left<0||frame.right>innerWidth+1)layout.push("overflow");
  const controls=[...root.querySelectorAll("button,input,summary,select")].filter(visible);
  for(const [i,e] of controls.entries()){
    const a=e.getBoundingClientRect();
    if(e.matches("button")&&!(e.innerText.trim()||e.getAttribute("aria-label")||e.getAttribute("aria-labelledby")))unnamed.push(i);
    if(a.left<frame.left-1||a.right>frame.right+1)layout.push(i);
    for(const next of controls.slice(i+1)){
      const b=next.getBoundingClientRect();
      if(a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)layout.push([i,next.tagName]);
    }
  }
  const ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
  function lum(e,fg){
    ctx.fillStyle="white";ctx.fillRect(0,0,1,1);
    const stack=[];
    for(let p=e;p;p=p.parentElement)stack.unshift(getComputedStyle(p).backgroundColor);
    if(fg)stack.push(fg);
    for(const value of stack){ctx.fillStyle=value;ctx.fillRect(0,0,1,1)}
    const [r,g,b]=[...ctx.getImageData(0,0,1,1).data].map(v=>{
      const n=v/255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;
    });
    return .2126*r+.7152*g+.0722*b;
  }
  const ratio=(a,b)=>(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  let text=21,ink=21,weak=[];
  const lines=[];
  for(const e of [root,...root.querySelectorAll("*")]){
    // 狭い幅で読み上げ専用になるサインイン手順は文字の描画領域がない。
    if(!visible(e)||getComputedStyle(e).clipPath==="inset(50%)"||e.closest(".sr-only,[data-phone-qr]"))continue;
    const s=getComputedStyle(e),bg=lum(e);
    for(const node of e.childNodes){
      if(node.nodeType!==3||!node.textContent.trim())continue;
      const range=document.createRange();range.selectNodeContents(node);
      for(const r of range.getClientRects()){
        if(r.left<frame.left-1||r.right>frame.right+1)layout.push("text "+e.tagName);
        if(r.width>1)lines.push(r);
      }
      const c=ratio(bg,lum(e,s.color));text=Math.min(text,c);
      if(c<4.5)weak.push(["text",e.tagName,+c.toFixed(2)]);
    }
    if(e.matches("svg:not([data-agent-icon])")&&!e.closest("[data-desktop-login] [aria-hidden=true]:not(svg)")){
      const c=ratio(bg,lum(e,s.color));ink=Math.min(ink,c);
      if(c<3)weak.push(["icon",e.classList[1],+c.toFixed(2)]);
    }
    if(e.matches("input[role=switch]")){
      const c=Math.min(ratio(lum(e.parentElement),bg),ratio(bg,lum(e,getComputedStyle(e,"::before").backgroundColor)));
      ink=Math.min(ink,c);
      if(c<3)weak.push(["switch",e.checked,+c.toFixed(2)]);
    }
    if(e.matches("button,input,[data-device-panel],[data-relay-owner]")&&parseFloat(s.borderTopWidth)>0){
      const back=lum(e.parentElement),c=Math.max(ratio(back,bg),ratio(back,lum(e,s.borderTopColor)));
      ink=Math.min(ink,c);
      if(c<3)weak.push(["edge",e.tagName,+c.toFixed(2)]);
    }
  }
  for(const [i,r] of lines.entries())for(const b of lines.slice(i+1)){
    if(Math.min(r.right,b.right)-Math.max(r.left,b.left)>2&&Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>3)layout.push("overlap");
  }
  return {layout,unnamed,text,ink,weak};
}"""


def verify(browser, folder, theme, lang, width, zoom=1):
    offset=(24 if lang=="en" else 0)+(12 if theme=="dark" else 0)
    print("CASE",lang,theme,zoom,flush=True)
    errors = []
    data, _ = seed(lang, None)
    data["unicrew.settings.v2"] = json.dumps(dict(authMode="subscription", appearance=dict(preset=theme, motion="reduce")))
    projects = json.loads(data["unicrew.projects.v1"])
    projects[0]["conversations"][0]["name"] = "打ち合わせの準備" if lang=="ja" else "Meeting preparation"
    data["unicrew.projects.v1"] = json.dumps(projects)
    data["unicrew.offices.v1"] = json.dumps(projects[0]["conversations"])
    init = """
      window.signed=true;window.ready=false;window.failure=null;window.notices=[];window.rule="control";
      window.advance=()=>{window.past+=130000;dispatchEvent(new Event('focus'))};
      window.past=0;const clock=Date.now;Date.now=()=>clock()+past;
      window.pulses=new Set();window.pending=[];window.approved=[];window.answered=[];
      window.waiting={key:"sample",device:DEVICE_PLACEHOLDER,access:"control"};
      window.second={key:"other",device:"A".repeat(43),access:"view"};
      const now=performance.now.bind(performance);let elapsed=0;
      performance.now=()=>now()+elapsed;
      window.beat=()=>{elapsed+=5000;for(const n of pulses)callbacks.get(n)?.({payload:window.scope})};
      Object.defineProperty(navigator,"clipboard",{value:{writeText:async v=>window.copied=v}});
    """ + f"const host={json.dumps(HOST)},device={json.dumps(DEVICE)};"
    init = init.replace("DEVICE_PLACEHOLDER",json.dumps(DEVICE))
    bridge = BRIDGE.replace("DATA", json.dumps(data)).replace("window.sent = [];",init+"window.sent=[];")
    bridge = bridge.replace('case "desktop_access": return {mode:"existing"};',MOCK)
    bridge = bridge.replace("if (args.event === 'agent:event')","if(args.event==='remote-relay://ended')window.endPhone=()=>callbacks.get(args.handler)?.({payload:{scope:window.scope,error:'CONNECTION_ENDED'}});if(args.event==='remote-relay://pulse')pulses.add(args.handler);if (args.event === 'agent:event')")
    with browser.new_context(locale=lang, device_scale_factor=zoom,viewport={"width":width//zoom,"height":1080//zoom},
                             color_scheme=theme, service_workers="block") as ctx:
        ctx.route("**/*", route)
        ctx.set_default_timeout(8000)
        ctx.add_init_script(bridge)
        page = ctx.new_page()
        page.on("pageerror",lambda e:errors.append(e.name))
        page.goto(URL)
        page.wait_for_function("calls.includes('poll')")
        page.wait_for_function("t=>document.documentElement.dataset.canvasSide===t",arg=theme)
        entry=page.locator(".crew-header [data-owner-active]")
        entry.focus()
        page.keyboard.press("Enter")
        panel=page.locator("[data-device-panel][open]")
        panel.wait_for()
        page.evaluate("document.fonts.ready")

        def capture(num,name,target=panel):
            page.mouse.move(1,1)
            target.evaluate("d=>d.scrollTop=0")
            result=target.evaluate(MEASURE)
            print(num,name,result,flush=True)
            if zoom==1:
                target.screenshot(path=str(folder / f"{offset+num:02d}-{lang}-{theme}-{name}.png"),animations="disabled")
            assert not result["layout"] and not result["unnamed"],(name,result)
            assert result["text"]>=4.5 and result["ink"]>=3,(name,result)

        def tab_to(selector):
            for _ in range(20):
                if page.evaluate("s=>document.activeElement.matches(s)",selector):return
                page.keyboard.press("Tab")
            raise AssertionError(selector)

        start=panel.locator("[data-device-start]")
        expect(start).to_have_text("この会話をスマホで使う" if lang=="ja" else "Use this chat on my phone")
        assert panel.locator("[data-device-advanced][open],[data-device-install],[data-device-direct],[data-device-peers],[data-device-signals]").count()==0
        def compare(name):
            if offset==0 and zoom==1:
                print("1280x800",name,panel.evaluate("""d=>[d.innerText.split("\\n").filter(Boolean).length,d.querySelector("[data-relay-approve]")?.getBoundingClientRect().bottom,innerHeight]"""),flush=True)
                panel.screenshot(path=str(folder / "comparison" / f"{name}.png"))
        page.set_viewport_size({"width":width//zoom,"height":800//zoom})
        compare("idle")
        page.set_viewport_size({"width":width//zoom,"height":1080//zoom})
        capture(2,"idle")
        start.click()
        status=panel.locator("[data-phone-state]")
        expect(status).to_have_text("つないでいます" if lang=="ja" else "Connecting")
        assert page.evaluate("window.dialogs===1")
        address="https://hub.uni-core.jp/connect/unicrew?pc="+HOST
        expect(panel.locator("[data-phone-url]")).to_have_text(address)
        expect(panel.locator("[data-phone-qr] rect")).to_have_attribute("fill","white")
        capture(4,"connecting")
        page.evaluate("window.ready=true;beat()")
        expect(status).to_have_text("スマホからつなげます" if lang=="ja" else "Ready to connect from your phone")
        capture(5,"ready")
        panel.locator("[data-phone-copy]").click()
        assert page.evaluate("window.copied")==address
        awake=panel.locator("[data-share-awake]")
        expect(awake).to_be_checked()
        awake.uncheck()
        panel.locator("[data-share-alert]").check()
        assert page.evaluate("window.notifications&&!calls.some(a=>['install','programInfo','tailInfo','prepare','online'].includes(a))")
        # 遅れて届く標準の cancel が、直後に開く別の許可依頼を閉じないようにする。
        panel.evaluate("""d=>{ window.lateCancel=0;
            d.addEventListener('cancel',()=>window.lateCancel++,{once:true}) }""")
        page.keyboard.press("Escape")
        expect(entry).to_be_focused()
        page.evaluate("""Object.defineProperty(document,"hasFocus",{value:()=>false});
            window.pending=[waiting];beat()""")
        expect(entry).to_have_attribute("data-phone-tone","waiting",timeout=7500)
        assert page.evaluate("window.lateCancel===0")
        assert entry.evaluate("""e=>{const h=e.closest("header").getBoundingClientRect(),r=e.getBoundingClientRect();
            return r.top>=h.top&&r.bottom<=h.bottom&&r.right<=h.right&&getComputedStyle(e).position!=="fixed"}""")
        assert page.locator(".crew-header [role=status]").filter(has_text="スマホ" if lang=="ja" else "Phone").count()
        badge=entry.evaluate(MEASURE)
        print("badge",badge,flush=True)
        assert not badge["layout"] and badge["text"]>=4.5 and badge["ink"]>=3,badge
        if zoom==1:
            page.locator(".crew-header").screenshot(path=str(folder/"header"/f"{lang}-{theme}.png"))
        for height in (640,800,1080):
            page.set_viewport_size({"width":width//zoom,"height":height//zoom})
            entry.focus()
            page.keyboard.press("Enter")
            panel.locator("[data-relay-approve]").wait_for()
            assert panel.evaluate("""d=>{
                const b=d.getBoundingClientRect();
                return d.scrollTop===0 && [...d.querySelectorAll(".phone-number,[data-relay-approve]")].every(n=>{
                    const r=n.getBoundingClientRect();
                    return r.top>=d.querySelector("header").getBoundingClientRect().bottom && r.bottom<=b.bottom && r.bottom<=innerHeight
                      && (!n.matches(".phone-number") || parseFloat(getComputedStyle(n).fontSize)>=28)
                });
            }"""),(height,zoom)
            if height==800:compare("approval")
            if height!=1080:page.keyboard.press("Escape")
        expect(panel.locator("[data-relay-enroll]")).to_contain_text("371 049")
        assert DEVICE not in panel.inner_html()
        expect(panel.locator("[data-phone-url]")).to_have_count(0)
        capture(6,"one-request")
        page.wait_for_function("window.notices.length===1")
        assert page.evaluate("notices[0].title==='UNICREW'&&!notices[0].body.includes('371')&&!notices[0].body.includes('preparation')&&!notices[0].body.includes('打ち合わせ')")
        page.evaluate("window.pending=[waiting,second];beat()")
        expect(panel.locator("[data-relay-enroll]")).to_have_count(2)
        capture(7,"two-requests")
        decline=panel.locator("[data-relay-decline]").last
        decline.click()
        expect(panel.locator("[data-relay-enroll]")).to_have_count(1)
        page.keyboard.press("Escape")
        expect(entry).to_be_focused()
        page.keyboard.press("Enter")
        tab_to("[data-relay-approve]")
        page.keyboard.press("Enter")
        approved=panel.locator("[data-relay-approved]")
        expect(approved).to_contain_text("371 049")
        assert page.evaluate("dialogs===1&&answered.length===2&&answered[0].key==='other'&&!answered[0].allow&&answered[1].key==='sample'&&answered[1].allow")
        assert not panel.locator("[data-device-advanced] [data-relay-approved],[data-phone-url]").count()
        capture(8,"connected")
        tab_to("[data-relay-revoke]")
        page.keyboard.press("Enter")
        expect(approved).to_have_count(0)
        expect(panel.locator("[data-phone-url]")).to_be_visible()
        page.keyboard.press("Escape")
        expect(entry).to_be_focused()
        page.keyboard.press("Enter")
        page.evaluate("window.approved=[{id:waiting.device,access:'control',online:true},{id:second.device,access:'view',online:false}];beat()")
        expect(panel.locator("[data-relay-revoke]")).to_have_count(2)
        capture(9,"two-phones")
        panel.locator("[data-phone-more]").click()
        expect(panel.locator("[data-phone-url]")).to_have_text(address)
        panel.locator("[data-phone-more]").click()
        page.evaluate("window.ready=false;window.failure='connect';beat()")
        expect(status).to_have_text("つなぎ直しています" if lang=="ja" else "Reconnecting")
        expect(panel.locator("[data-relay-revoke]").first).to_be_disabled()
        capture(10,"retrying")
        page.evaluate("window.failure='disabled';beat()")
        expect(panel.locator("[data-phone-closed]")).to_be_visible()
        assert not panel.locator("[data-phone-qr],[data-phone-url],[data-phone-more],[data-phone-copy]").count()
        capture(11,"paused")
        page.evaluate("endPhone()")
        expect(panel.locator("[data-owner-notice]")).to_be_visible()
        capture(12,"ended")
        page.evaluate("window.approved=[];window.failure=null;window.ready=true")
        start.click()
        panel.locator("[data-device-stop]").click()
        expect(start).to_be_visible()
        assert page.evaluate("calls.filter(a=>a==='stop').length===1")
        # 端末の許可を頼む前に共有範囲を説明し、1会話用の招待を混ぜない。
        offer=panel.locator("[data-desk-offer]")
        expect(offer).to_contain_text("過去の会話と、これから作る会話も含みます" if lang=="ja" else "including past ones from earlier versions and new ones")
        desk_button=offer.locator("button")
        expect(desk_button).to_be_enabled()
        desk_button.click()
        expect(panel.locator("[data-device-stop]")).to_be_enabled()
        expect(offer).to_have_count(0)
        expect(panel.locator("[data-phone-url],[data-phone-qr],[data-share-alert]")).to_have_count(0)
        capture(13,"runner")
        panel.locator("[data-device-stop]").click()
        expect(offer).to_be_visible()
        assert page.evaluate("calls.filter(a=>a==='stop').length===2&&!window.scope")
        page.evaluate("window.rule='off';advance()")
        expect(panel.locator("[data-device-limits]")).to_be_visible()
        expect(offer).to_have_count(0)
        expect(start).to_have_count(0)
        capture(3,"blocked")
        page.evaluate("window.offline=true;advance()")
        expect(panel.locator("[data-phone-card]")).to_have_count(0)
        expect(panel.locator("[data-device-logout]")).to_be_visible()
        panel.locator("[data-device-logout]").click()
        login=page.locator("[data-desktop-login][open]")
        login.locator("[data-device-name]").wait_for()
        capture(1,"signed-out",login)
        assert page.evaluate("calls.filter(a=>a==='stop').length===2&&calls.includes('signout')&&!sent.length")
        assert page.evaluate("window.notices.length===2")
        assert not errors,errors


if __name__ == "__main__":
    out=Path(sys.argv[1])
    (out/"header").mkdir(parents=True,exist_ok=True)
    (out/"comparison").mkdir(exist_ok=True)
    with sync_playwright() as pw:
        chromium=pw.chromium.launch(headless=True)
        for index, (language,side) in enumerate([(lang,theme) for lang in ("ja","en") for theme in ("light","dark")]):
            if len(sys.argv)>2 and int(sys.argv[2])!=index:continue
            verify(chromium,out,side,language,1280,2 if "--zoom" in sys.argv else 1)
        chromium.close()
