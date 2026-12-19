import { t } from "../i18n";
import { recording, visibleStrip } from "../page-recording";
import type { PageTheme } from "../preview-display";
import { previewUrl, type PreviewTab } from "./preview-desk";
import { dataAnswer, invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { jpegPreview, sharePicture } from "./visual-reply";
import { integer, only, sameMembers, shareable, type WorkspaceTool } from "./workspace-scope";

export const PREVIEW_ACTIONS=["preview_list","preview_status","preview_close","preview_open","preview_dialog",
  "preview_act","preview_evaluate","preview_wait_for","preview_snapshot","preview_resize","preview_set_appearance",
  "preview_navigate","preview_recording_start","preview_recording_stop"];

const delay=(ms:number)=>new Promise<void>((resolve)=>setTimeout(resolve,ms));
const failed=():ToolResult=>[false,"The tab, page or requested operation is unavailable. Check the visible tab and pending dialogs. Do not bypass restrictions or resend declined actions."];
const field=(v:unknown,max:number):v is string=>shareable(v,max) && !/[\r\n\t]/.test(v);
type Params=Record<string,unknown>;
type Dialog={ticket:string;kind:string;message:string};

async function inspect(owner:string,url:string,request:object) {
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<Params & {dialog?:Dialog|null}>("inspect_page",{id:owner,url,request});
}

async function screenshot(tab:PreviewTab,owner:string) {
  const {invoke}=await import("@tauri-apps/api/core");
  const session=crypto.randomUUID();
  const capture=(request:object)=>invoke<ArrayBuffer>("record_page",{id:owner,session,request});
  await capture({action:"start",clicks:false,keys:false});
  try {
    const data=await capture({action:"frame"});
    if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength>12*1024*1024) throw Error("RECORD_SIZE");
    const bitmap=await createImageBitmap(new Blob([data],{type:"image/jpeg"}));
    try {
      const view=tab.viewport;
      if (!view || !view.clientWidth) throw Error("PREVIEW_INACTIVE");
      const strip=visibleStrip(bitmap.width,view);
      const frame=await createImageBitmap(bitmap,strip.x,0,strip.width,bitmap.height);
      try {return jpegPreview(frame,frame.width,frame.height,"preview.jpg");} finally {frame.close();}
    } finally {bitmap.close();}
  } finally {await capture({action:"stop"});}
}

export function previewRequest(action:string,args:Params):Params|undefined {
  if (args.tab!==undefined && !field(args.tab,40)) return;
  const exact=(...keys:string[])=>only(args,["tab",...keys]);
  const optional=(value:unknown,limit:number)=>value===undefined || field(value,limit);
  const flag=(v:unknown)=>v===undefined || typeof v==="boolean";
  switch (action) {
    case "preview_status":
    case "preview_recording_stop": if(exact()) return {}; break;
    case "preview_close": if(exact() && args.tab) return {}; break;
    case "preview_navigate": {
      if (!exact("mode","url")) return;
      const {mode,url}=args;
      if (mode==="go" && previewUrl(url)) return {action:"navigate",url};
      if (url===undefined && (mode==="reload" || mode==="back" || mode==="forward")) return {action:mode};
      break;
    }
    case "preview_set_appearance":
      if(exact("theme") && ["system","light","dark"].includes(args.theme as string)) return {theme:args.theme};
      break;
    case "preview_resize":
      if(exact("width") && integer(args.width,240,2400)) return {width:args.width};
      if(exact("fit") && args.fit===true) return {fit:true};
      break;
    case "preview_dialog":
      if(exact()) return {action:"dialog"};
      if(exact("ticket","accept","text") && typeof args.accept==="boolean" && field(args.ticket,24) &&
        /^\d+$/.test(args.ticket) && optional(args.text,500) && (args.text===undefined || args.accept)) {
        return {action:"answer",ticket:args.ticket,accept:args.accept,text:args.text};
      }
      break;
    case "preview_snapshot":
      if(exact("image") && flag(args.image)) return {action:"snapshot"};
      break;
    case "preview_act": {
      const {op,selector,value}=args;
      if (!exact("op","selector","value") || !field(selector,512) || !["click","select","fill","scroll","check","hover"].includes(op as string)) return;
      if (op==="fill" || op==="select" ? !field(value,500) : value!==undefined) return;
      return {action:"act",op,selector,value};
    }
    case "preview_evaluate":
      if(exact("expression") && field(args.expression,512)) return {action:"evaluate",expression:args.expression};
      break;
    case "preview_wait_for":
      if (exact("selector","text","seconds") && (args.selector!==undefined || args.text!==undefined)
        && optional(args.selector,512) && optional(args.text,256) && integer(args.seconds??5,1,30)) {
        return {action:"wait",selector:args.selector,text:args.text};
      }
      break;
    case "preview_recording_start":
      if(exact("clicks") && flag(args.clicks)) return {clicks:args.clicks===true,keys:false};
      break;
  }
}

export async function previewAction(tool:WorkspaceTool,members:Office[]):Promise<ToolResult>{
  const {call:{action,arguments:args},locale}=tool;
  const desk=tool.preview?.();
  const valid=()=>!!desk && tool.preview?.()===desk && tool.settings().browserTools===true && sameMembers(tool,members);
  const label=(key:string)=>t("toolReview."+key,undefined,locale);
  if (!desk || !valid()) return [false,"Review tabs are unavailable. They require Windows and the user's browser and workspace permissions."];
  try {
    if (action==="preview_open") {
      const url=previewUrl(args.url);
      if (!url || !only(args,["url"]) || desk.tabs.length>=4 || desk.selected?.activeRecording) return invalid();
      if (!await tool.review("run",label("openTab"),url.href) || !valid()) return refused();
      const tab=desk.add(url);
      if (!tab) return failed();
      for(let step=0;step<100 && !tab.state.url && tab.phase!=="failed" && tool.current();step++) await delay(40);
      if (!valid() || !desk.tabs.includes(tab)) return refused();
      if (tab.phase==="failed") {desk.close(tab);return failed();}
      return dataAnswer({tab:tab.key,opened:!!tab.state.url,status:tab.phase});
    }
    const tab=desk.byId(args.tab);
    if (action==="preview_list" || action==="preview_status") {
      if (action==="preview_list" ? !only(args,[]) : !previewRequest(action,args) || (args.tab!==undefined && !tab)) return invalid();
      const list=action==="preview_list"?desk.tabs:tab?[tab]:[];
      const data={tabs:list.map((item)=>item.summary()),active:desk.selected?.key??null};
      const result=await shareData(tool,label("tabs"),data);
      return valid()?result:refused();
    }
    const request=previewRequest(action,args);
    if (!request || !tab) return invalid();
    if (action==="preview_close") {
      if (tab.activeRecording) return invalid();
      const revision=tab.revision;
      if (!await tool.review("remove",label("closeTab"),tab.state.url??tab.origin) || !valid() ||
          tab.revision!==revision || tab.activeRecording || !desk.close(tab)) return refused();
      return dataAnswer({closed:true});
    }
    if (desk.selected!==tab || desk.minimized) {
      if (!await tool.review("run",label("showTab"),tab.state.url??tab.origin) || !valid() || !desk.focus(tab)) return refused();
    }
    const current=()=>desk.selected===tab && !desk.minimized && tool.current();
    const visible=async()=>{
      for(let step=0;step<60 && current() && (!tab.owner || !tab.state.url);step++) await delay(40);
      if (!current() || !tab.owner?.startsWith("ucp-") || !tab.state.url) throw Error("PREVIEW_INACTIVE");
      return tab.owner;
    };
    const owner=await visible();
    const url=tab.state.url!;
    const revision=tab.revision;
    const unchanged=()=>current() && tab.state.url===url && tab.revision===revision && tab.lastOwner===owner;
    const ready=async()=>unchanged() && await visible()===owner && unchanged() && valid();
    const reviewOperation=async(key:string,details:object=args)=>{
      const text=JSON.stringify({url,...details},null,2);
      return shareable(text,12_000) && unchanged() && await tool.review("run",label(key),text) && await ready();
    };
    if (action==="preview_navigate") {
      const op=request.action;
      if ((op==="navigate" && previewUrl(request.url)?.origin!==tab.origin) || (op==="back" && !tab.state.back) ||
          (op==="forward" && !tab.state.forward) || tab.activeRecording) return invalid();
      if (!await reviewOperation("navigateTab",{operation:request})) return refused();
      const state=await tab.controls.current?.send(request as {action:"back"|"forward"|"reload"}|{action:"navigate";url:string});
      return state && current()?dataAnswer({requested:true}):failed();
    }
    if (action==="preview_resize" || action==="preview_set_appearance") {
      if (tab.activeRecording) return invalid();
      if (!await reviewOperation("displayTab")) return refused();
      tab.display=action==="preview_resize"?{...tab.display,customWidth:request.width as number|undefined}
        :{...tab.display,theme:request.theme as PageTheme};
      desk.publish();
      return dataAnswer({requested:request});
    }
    if (action==="preview_recording_start") {
      if (recording.read().phase!=="idle" || !tab.viewport) return invalid();
      if (!await reviewOperation("recordTab",{...request,audio:false}) || !tab.viewport || recording.read().phase!=="idle") return refused();
      await recording.start("main",owner,{clicks:request.clicks===true,keys:false,viewport:tab.viewport});
      for(let step=0;step<40 && recording.read().phase==="starting";step++) await delay(50);
      if (!unchanged() || !valid() || !tab.activeRecording || recording.read().phase!=="recording") {tab.stop();return failed();}
      return dataAnswer({recording:true});
    }
    if (action==="preview_recording_stop") {
      if (!tab.activeRecording) return invalid();
      if (!await reviewOperation("finishTab") || !tab.activeRecording) return refused();
      tab.stop();
      for (let step=0;step<80 && recording.read().phase==="stopping";step++) await delay(50);
      const state=recording.read();
      if (state.phase!=="ready" || !current()) return failed();
      return dataAnswer({stopped:true,localReview:true,seconds:state.seconds,format:state.format,bytes:state.bytes});
    }
    if (action==="preview_wait_for") {
      if (!await reviewOperation("waitTab")) return refused();
      const end=performance.now()+Number(args.seconds??5)*1000;
      do {
        if (!unchanged() || tab.owner!==owner) return refused();
        const response=await inspect(owner,url,request);
        if (response.ready===true && unchanged()) return dataAnswer({ready:true});
        await delay(250);
      } while (performance.now()<end);
      return unchanged()?dataAnswer({ready:false}):refused();
    }
    if (action==="preview_act") {
      // 確認前は対象だけを調べる。入力文と選択する値はページに渡さない。
      const before=await inspect(owner,url,{action:"act",op:request.op,selector:request.selector});
      if (!field(before.expected,4096) || !before.target || !unchanged()) return failed();
      if (!await reviewOperation("actTab",{target:before.target,operation:request})) return refused();
      const response=await inspect(owner,url,{...request,expected:before.expected});
      if(response.dialogPending===true && current()) return dataAnswer({dialogPending:true,next:"Call preview_dialog. Do not repeat the action."});
      return response.done===true && current()?dataAnswer({done:true}):failed();
    }
    if (request.action==="answer") {
      const {dialog}=await inspect(owner,url,{action:"dialog"});
      if (!dialog || dialog.ticket!==args.ticket || (args.text!==undefined && dialog.kind!=="prompt") ||
          /password|secret|passcode|パスワード|暗証|認証コード/iu.test(dialog.message)) return invalid();
      if (!await reviewOperation("answerTab",{dialog,response:request})) return refused();
      const response=await inspect(owner,url,request);
      return response.answered===true && current()?dataAnswer({answered:true}):failed();
    }
    if (args.image && tab.activeRecording) return invalid();
    if (!await reviewOperation("readTab",{operation:request,image:args.image===true})) return refused();
    const response=await inspect(owner,url,request);
    if (!unchanged() || !shareable(JSON.stringify(response),16_000)) return refused();
    const result=args.image===true
      ?await sharePicture(tool,await screenshot(tab,owner),response,unchanged)
      :await shareData(tool,label("shareTab"),response);
    return unchanged() && valid()?result:refused();
  } catch {
    console.warn("依頼用タブの状態または確認したページ操作を検証できませんでした");
    return failed();
  }
}
