"""配布用画面のテーマごとに、描画色を sRGB に変換してコントラストを測る。"""
import json
from verify_chat_recovery import BRIDGE, URL, route, seed, sync_playwright
from verify_thread_details import MOCK

MEASURE = """root=>{
  const style=getComputedStyle(root);
  const ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
  function lum(color,bg="white"){
    ctx.fillStyle=bg; ctx.fillRect(0,0,1,1);
    ctx.fillStyle=color; ctx.fillRect(0,0,1,1);
    const [r,g,b]=[...ctx.getImageData(0,0,1,1).data].map(n=>{
      const x=n/255;
      return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
    });
    return .2126*r+.7152*g+.0722*b;
  }
  const pairs=[];
  function ratio(kind,id,fg,bg) {
    const a=lum(fg,bg), b=lum(bg);
    pairs.push([kind,id,(Math.max(a,b)+.05)/(Math.min(a,b)+.05)]);
  }
  const color=k=>style.getPropertyValue("--"+k).trim();
  if(root.matches(".settings-panel")){
    for(const surface of ["s-canvas","s-rail","s-tile"]){
      for(const k of ["s-ink","s-muted"]) ratio("text",surface+"/"+k,color(k),color(surface));
    }
    ratio("text","selected",color("s-ink"),color("s-picked"));
    ratio("text","close",color("s-canvas"),color("s-focus"));
    // アイコンの背景は透明。実際に重なる面を下から描き、白地と誤認しない。
    const icons=root.querySelectorAll(".set-tile");
    if(!icons.length)throw Error("設定にアイコンがありません");
    for(const icon of icons){
      const tile=getComputedStyle(icon);
      if(tile.backgroundColor!=="rgba(0, 0, 0, 0)"||tile.backgroundImage!=="none")
        throw Error("設定アイコンに背景が残っています");
      const surfaces=[];
      for(let node=icon.parentElement;node;node=node.parentElement){
        surfaces.unshift(getComputedStyle(node).backgroundColor);
        if(node===root)break;
      }
      ctx.fillStyle="white";ctx.fillRect(0,0,1,1);
      for(const surface of surfaces){ctx.fillStyle=surface;ctx.fillRect(0,0,1,1)}
      const panel="rgb("+[...ctx.getImageData(0,0,1,1).data].slice(0,3).join(",")+")";
      ratio("icon",icon.dataset.size,tile.color,panel);
    }
    const select=getComputedStyle(root.querySelector("[data-testid=setting-timeFormat]"));
    ratio("icon","select border",select.borderTopColor,select.backgroundColor);
    for(const k of ["s-muted","s-focus"]) ratio("icon","switch "+k,color(k),color("s-tile"));
  }else{
    for(const k of ["crew-ink","crew-muted","d-ok","d-bad","d-merged","d-warn"]){
      ratio("text",k,color(k),color("crew-panel"));
    }
    ratio("text","waiting",color("d-warn"),color("d-warn-bg"));
    const bar=root.querySelector(".details-bar");
    ctx.fillStyle=color("crew-panel");ctx.fillRect(0,0,1,1);
    ctx.fillStyle=getComputedStyle(bar).backgroundColor;ctx.fillRect(0,0,1,1);
    const bg="rgb("+[...ctx.getImageData(0,0,1,1).data].slice(0,3).join(",")+")";
    for(const k of ["crew-focus","d-warn","d-bad"]) ratio("icon","bar "+k,color(k),bg);
    ratio("icon","working",color("d-run"),color("crew-panel"));
  }
  return pairs;
}"""


def check(browser, theme):
    data, _ = seed("ja",None)
    settings = json.loads(data["unicrew.settings.v2"])
    settings["appearance"]=dict(preset="dark" if theme=="dark" else "default",
        motion="reduce",contrast="high" if theme=="high" else "normal")
    if theme=="white":
        settings["appearance"]["bg"]="#ffffff"
    data["unicrew.settings.v2"]=json.dumps(settings)
    with browser.new_context(locale="ja",viewport=dict(width=1440,height=940),service_workers="block") as ctx:
        ctx.route("**/*",route)
        ctx.add_init_script(BRIDGE.replace("DATA",json.dumps(data)).replace("switch (cmd) {",MOCK))
        page=ctx.new_page()
        page.goto(URL)
        page.locator("[data-toggle-details]:visible").first.click()
        card=page.locator("[data-thread-details-card]")
        card.locator(".details-bar").first.wait_for()
        pairs=card.evaluate(MEASURE)
        page.keyboard.press("Escape")
        page.keyboard.press("Control+,")
        pairs+=page.locator(".settings-panel").evaluate(MEASURE)
        bad=[]
        for kind,minimum in [("text",4.5),("icon",3)]:
            values=[(ratio,name) for k,name,ratio in pairs if k==kind]
            print(theme,kind,len(values),min(values),flush=True)
            bad.extend((name,ratio) for ratio,name in values if ratio<minimum)
        if bad:
            print("NG",theme,bad,flush=True)
        return not bad


if __name__=="__main__":
    with sync_playwright() as p, p.chromium.launch() as b:
        assert all([check(b,t) for t in ("standard","white","dark","high")])
