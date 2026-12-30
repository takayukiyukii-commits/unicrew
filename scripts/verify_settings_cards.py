"""配布用画面の全節を実際に順に開く。保存先と IPC は検査専用、外部通信なし。"""
import json
import sys
from pathlib import Path
from verify_chat_recovery import BRIDGE, URL, expect, route, seed, sync_playwright

MEASURE=r"""e=>{
                const b=e.closest('.settings-body');
                const visible=x=>x.getClientRects().length && getComputedStyle(x).visibility!=="hidden";
                const rows=[...e.querySelectorAll('.set-row, summary, [data-testid=setting-devicesOpen], [data-testid=setting-archiveOpen], [data-testid=setting-displayNames], [data-testid=setting-routines], [data-testid=setting-microphone], .set-heading, .usage-name, .set-agents li, .set-link, .set-field, [data-side-tabs] li, [data-testid=setting-userAccent], [data-settings-sec=shortcuts] ul>li')].filter(visible);
                const missing=rows.filter(x=>![...x.querySelectorAll(".set-tile svg,img,.agent-mark")].some(visible)).map(x=>x.textContent.slice(0,32));
                const boxes=[...e.querySelectorAll(':scope > *, .set-box')].filter(x=>visible(x)&&parseFloat(getComputedStyle(x).borderTopWidth)>0);
                const right=e.getBoundingClientRect().right;
                const spill=Math.max(0,...rows.map(row=>Math.floor(row.getBoundingClientRect().right-right)));
                const headings=[...e.querySelectorAll("h3,h4,h5,legend")].filter(x=>visible(x)&&!x.closest(".set-heading,.usage-name"))
                    .map(x=>x.innerText.slice(0,40));
                // 透明な枠や重なった背景も、画面に出る色に合成して比較する。
                const ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
                const paint=(color,back)=>{
                    ctx.fillStyle=back;
                    ctx.fillRect(0,0,1,1);
                    ctx.fillStyle=color;
                    ctx.fillRect(0,0,1,1);
                    const rgb=ctx.getImageData(0,0,1,1).data;
                    return "rgb("+rgb[0]+","+rgb[1]+","+rgb[2]+")";
                };
                const cache=new Map();
                function background(x){
                    if(!x) return "white";
                    if(!cache.has(x)) cache.set(x,paint(getComputedStyle(x).backgroundColor,background(x.parentElement)));
                    return cache.get(x);
                }
                const lum=color=>{
                    const [r,g,b]=color.match(/\d+/g).map(v=>{
                        const n=v/255;
                        return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;
                    });
                    return .2126*r+.7152*g+.0722*b;
                };
                function contrast(a,b){
                    const x=lum(a),y=lum(b);
                    return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
                }
                const weak=[];
                let checked=0;
                for(const el of e.querySelectorAll("input:not([type=checkbox],[type=radio],[type=color],[type=range],[type=file]),select,textarea,button")){
                    if(!visible(el) || el.matches("button:disabled")) continue;
                    const style=getComputedStyle(el),button=el.tagName==="BUTTON";
                    if(button && (el.matches(".set-link")||style.textDecorationLine.includes("underline")||el.querySelector("svg"))) continue;
                    const back=background(el.parentElement),face=background(el);
                    const edge=parseFloat(style.borderTopWidth)>0 ? paint(style.borderTopColor,face) : face;
                    const ratio=Math.max(contrast(back,edge),contrast(back,face));
                    checked++;
                    if(ratio<(button?1.6:3)) weak.push([el.dataset.testid||el.getAttribute("aria-label")||el.innerText.slice(0,22)||el.type,+ratio.toFixed(2)]);
                }
                return [b.scrollWidth-b.clientWidth,Math.max(spill,e.scrollWidth-e.clientWidth),boxes.length,missing,rows.length,headings,weak,checked];
            }"""

# 大きさだけ決まっていて、絵が読めていない画像
UNREAD=r"""async e=>{
                const shown=[...e.querySelectorAll("img")].filter(x=>x.getClientRects().length);
                await Promise.all(shown.map(x=>x.decode().catch(()=>{})));
                return shown.filter(x=>!x.naturalWidth).map(x=>x.src.slice(0,40));
            }"""

def verify(browser, out, before, lang, width, dark, scale):
    label = f"{lang}-{width}-{'dark' if dark else 'light'}-{scale}"
    data, _ = seed(lang, None)
    settings = json.loads(data["unicrew.settings.v2"])
    settings["appearance"] = dict(preset="dark" if dark else "default", motion="reduce", textScale=scale,
                                  contrast="high" if scale > 1 else "normal")
    data["unicrew.settings.v2"] = json.dumps(settings)
    # 架空のIPCだけでは実際の文字が拡大されない。倍率を反映した表示領域と画素密度でも確認する。
    viewport=dict(width=round(width/scale),height=round(900/scale))
    with browser.new_context(locale=lang, viewport=viewport, device_scale_factor=scale, service_workers="block") as ctx:
        ctx.set_default_timeout(7000)
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace(
            'switch (cmd) {', '''switch (cmd) {
                case "plugin:webview|set_webview_zoom": window.zoomRequest=args.value;return;
                case "api_key_status": return "empty";
                case "browser_auth_accounts": case "cli_profiles": return [];''') + """
            if(window.__TAURI_INTERNALS__)window.__TAURI_INTERNALS__.metadata={
                currentWindow:{label:'main'},currentWebview:{label:'main'}
            };
        """)
        page = ctx.new_page()
        errors=[]
        page.on("pageerror",lambda err:errors.append(err.name))
        page.goto(URL)
        page.locator("[data-boss-composer]:visible").first.focus()
        page.keyboard.press("Control+,")
        panel=page.locator(".settings-panel")
        panel.wait_for()
        if scale>1:
            page.wait_for_function("value=>window.zoomRequest===value",arg=scale)
            assert page.evaluate("innerWidth") == viewport["width"]
        links=page.locator("[data-settings-page]")
        links.first.wait_for()
        sections=links.evaluate_all("items=>items.map(x=>x.dataset.settingsPage)")
        assert len(sections)==24 and len(set(sections))==len(sections),sections
        if "--preview-only" in sys.argv:
            sections=["preview"]
        bad=[]
        row_count=control_count=0
        for section in sections:
            page.locator(f'[data-settings-page="{section}"]').click()
            sec=page.locator(f'[data-settings-sec="{section}"]:visible')
            sec.wait_for()
            page.evaluate("document.querySelector('.settings-body').scrollTop=0")
            page.evaluate("()=>document.fonts.ready")
            if not before and section=="general" and lang=="ja" and width==1360 and not dark:
                # 複製した行で絵・幅・見出し・枠を壊し、読めない絵も足して、5種類の不具合をすべて拾えるか確かめる。
                sec.evaluate("""e=>{
                    const original=e.querySelector('.set-row');
                    const row=original.cloneNode(true);
                    original.after(row);
                    const icon=row.querySelector('.set-tile svg');
                    icon.remove();
                    row.append(document.createElement("h4"));
                    const input=document.createElement("input");
                    input.style.cssText="border:0!important;background:transparent!important;transition:none";
                    row.append(input);
                    row.style.setProperty('min-width','2000px','important');
                    row.style.transition='none';
                    row.style.transform='translateX(2200px)';
                    // 行の外に置く（行の中の絵は、行のアイコンに数える）
                    const picture=Object.assign(new Image(20,20),{src:"data:image/png;base64,AAAA"});
                    e.append(picture);
                    window.restoreRow=()=>{row.remove();picture.remove();};
                }""")
                broken=sec.evaluate(MEASURE)
                assert max(broken[:2])>0 and len(broken[3])==1,(broken,sec.locator(".set-row").first.bounding_box(),sec.bounding_box())
                assert len(broken[5])==1 and ["text",1] in broken[6],broken
                assert len(sec.evaluate(UNREAD))==1
                page.evaluate("restoreRow()")
                print("UI_POISON icon, overflow, heading, invisible control and unread picture detected",flush=True)
            if width==1360 or section in {"general","chat","ai","appearance","permissions","tools","organization","usage"}:
                page.screenshot(path=str(out/f"{label}-{section}.png"),animations="disabled")
            if before:
                continue
            # 折りたたみの値が矢印に押されて絵の幅で縦書きになる場合も検出する。
            assert sec.evaluate("""e=>[...e.querySelectorAll("summary>.set-value")].every(x=>
                !x.getClientRects().length || x.getBoundingClientRect().width>60)"""),(label,section,"summary")
            if section=="usage":
                # つながっている2つの AI が、会社の印つきで並ぶ
                expect(sec.locator("[data-quota-provider]")).to_have_count(2)
                for provider in ("claude","codex"):
                    row=sec.locator(f"[data-quota-provider={provider}]")
                    expect(row).to_be_visible()
                    expect(row.locator(f"[data-official-mark={provider}] img:visible")).to_have_count(1)
            if section=="organization":
                assert sec.evaluate("""e=>{
                    const tabs=e.querySelectorAll("[data-side-tabs] li");
                    return tabs.length===6 && [...tabs].every(row=>row.getBoundingClientRect().height>=40 &&
                        row.querySelector(".set-tile")?.getBoundingClientRect().width===34);
                }"""),(label,section,"side tabs")
            if section=="preview":
                assert sec.evaluate("""e=>{
                    const url=e.querySelector("[data-testid=setting-browserCustomSearchUrl]");
                    const engine=e.querySelector("[data-testid=setting-browserSearchEngine]");
                    const box=getComputedStyle(e.querySelector(".uci-archive"));
                    const hint=e.querySelector("#preview-width-hint").parentElement;
                    return url.clientWidth===engine.clientWidth && box.paddingLeft==="14px" &&
                        box.backgroundColor!=="rgba(0, 0, 0, 0)" && getComputedStyle(hint).marginLeft==="47px";
                }"""),(label,section,"search, archive, hint")
            # 開いたあとに描画される入れ子の折りたたみも対象にする。
            for _ in range(6):
                if not sec.evaluate("""e=>{
                    const closed=e.querySelectorAll("details:not([open])");
                    closed.forEach(d=>d.open=true);
                    return closed.length;
                }"""):
                    break
                page.wait_for_timeout(100)
            else:
                raise AssertionError((label,section,"details"))
            unread=sec.evaluate(UNREAD)
            assert not unread,(label,section,"picture",unread)
            info=sec.evaluate(MEASURE)
            row_count+=info[4]
            control_count+=info[7]
            if lang=="ja" and width==1360:
                print("CARDS_DOM",section,*info,flush=True)
            if max(info[:2])>0 or not info[2] or info[3] or info[5] or info[6]:
                bad.append([section,*info])
            if "--expanded" in sys.argv:
                page.screenshot(path=str(out/"expanded"/f"{label}-{section}.png"),animations="disabled")
        assert not errors,errors
        print("UI_CARDS",label,len(sections),"rows",row_count,"controls",control_count,bad,flush=True)
        return before or not bad

def main():
    out=Path(sys.argv[1])
    out.mkdir(parents=True,exist_ok=True)
    before="--before" in sys.argv
    cases=[(lang,w,d,1) for lang in ("ja","en") for w in (1360,720,390) for d in (False,True)]+[("ja",720,True,1.3),("en",390,False,1.3)]
    if "--sample" in sys.argv: cases=cases[:2]+cases[4:5]+cases[-1:]
    with sync_playwright() as p, p.chromium.launch() as browser:
        assert all([verify(browser,out,before,*case) for case in cases])

if __name__=="__main__":
    main()
