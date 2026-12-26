import { t } from "../i18n";
import { recording, visibleStrip } from "../page-recording";
import type { PageTheme } from "../preview-display";
import { jobKey } from "../browser-workspace/ownership";
import { inspectionUrl } from "../site-inspection/boundary";
import { recoverReference } from "../site-inspection/references";
import { previewUrl, type PreviewTab } from "./preview-desk";
import { dataAnswer, invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { jpegPreview, sharePicture } from "./visual-reply";
import { integer, only, sameMembers, shareable, type WorkspaceTool } from "./workspace-scope";

export const PREVIEW_ACTIONS=["request_login","preview_list","preview_status","preview_close","preview_open","preview_dialog",
  "preview_act","preview_evaluate","preview_wait_for","preview_snapshot","preview_resize","preview_set_appearance",
  "preview_navigate","preview_recording_start","preview_recording_stop"];

const delay=(ms:number)=>new Promise<void>((resolve)=>setTimeout(resolve,ms));
const failed=():ToolResult=>[false,"The tab, page or requested operation is unavailable. Check the visible tab and pending dialogs. Do not bypass restrictions or resend declined actions."];
const field=(v:unknown,max:number):v is string=>shareable(v,max) && !/[\r\n\t]/.test(v);
type Params=Record<string,unknown>;
type Dialog={ticket:string;kind:string;message:string};

function reference(value:unknown) {
  if (!value || typeof value!=="object") return {};
  const {tag,role,label}=value as Params;
  return {tag:field(tag,32)?tag:undefined,role:field(role,32)?role:undefined,label:field(label,120)?label:undefined};
}

async function inspect(owner:string,url:string,request:object,background=false) {
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<Params & {dialog?:Dialog|null}>("inspect_page",{id:owner,url,request,background});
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
  const run=tool.getRun();
  const job=tool.staff.lead && run?.officeId===tool.office.id ? desk?.jobFor(run,tool.staff.id) : undefined;
  const valid=()=>!!desk && !!job && tool.preview?.()===desk && tool.settings().browserTools===true &&
    jobKey(tool.getRun(),tool.staff.id)===job.key && sameMembers(tool,members);
  const label=(key:string)=>t("toolReview."+key,undefined,locale);
  if (!desk || !job || !valid()) return action==="request_login" ? dataAnswer({status:"stopped"}) :
    [false,"Review tabs are unavailable. They require Windows and the user's browser and workspace permissions."];
  const tab=action==="request_login" && args.tab===undefined && desk.selected?.job===job ? desk.selected : desk.byId(args.tab,job);
  const mine=()=>valid() && !!tab && desk.byId(tab.key,job)===tab;
  const signingIn=()=>desk.tabs.some(item=>item.login==="waiting");
  if (action==="request_login") {
    // AIの引数で別の保存先を探さない。本人の選択と全項目が一致するときだけ承認画面へ。
    const stopped=()=>dataAnswer({status:"stopped"});
    const connection=tab?.connection;
    if (!tab || !desk.login || !mine() || !connection || !only(args,["site","profile","job","connectionID"]) ||
        args.site!==tab.origin || args.job!==job.id || connection.job!==args.job ||
        connection.site!==args.site || connection.profile!==args.profile || connection.connectionID!==args.connectionID ||
        desk.minimized || desk.selected!==tab || tab.activeRecording || tab.inspecting || tab.pending) return stopped();
    const current=()=>mine() && desk.selected===tab && !desk.minimized && tab.connection===connection;
    try {
      if (tab.protected || tab.login==="waiting") {
        const result=await desk.loginStatus?.(connection);
        if (!current()) return stopped();
        if (result?.status==="success" && tab.protected) return dataAnswer({status:"success"});
        if (result?.status==="waiting" || result?.status==="success") return dataAnswer({status:"waiting"});
        tab.disconnect("expired");
        return stopped();
      }
      if (signingIn() || tab.login==="stopped" || tab.login==="expired" || tab.login==="failed") return stopped();
      if (!await tool.review("run",locale==="ja"?"本人にログインを依頼":"Ask the user to sign in",tab.origin) ||
          !current() || tab.activeRecording || tab.inspecting || tab.pending || signingIn()) return stopped();
      tab.login="waiting";
      tab.note("login","waiting");
      const result=await desk.login(connection);
      if (!current()) return stopped();
      if (result.status==="success" && !tab.protected && !tab.authorize(connection)) return stopped();
      if (result.status==="failed" || result.status==="stopped") {
        tab.disconnect();
        tab.login=result.status;
        tab.note("login",result.status);
      }
      return ["success","failed","waiting","stopped"].includes(result.status)?dataAnswer({status:result.status}):stopped();
    } catch {
      if (current()) {tab.disconnect();tab.login="failed";tab.note("login","failed");}
      return dataAnswer({status:"failed"});
    }
  }
  let busy:PreviewTab|undefined;
  let succeeded=false;
  const perform=async():Promise<ToolResult>=>{
    if (signingIn() && action!=="preview_status" && action!=="preview_list") return refused();
    if (action==="preview_open") {
      const url=previewUrl(args.url);
      if (!url || !only(args,["url","background"]) || desk.tabs.length>=4 ||
        args.background!==undefined && typeof args.background!=="boolean") return invalid();
      // 確認中に本人が別の作業に移った場合も、そのタブを隠さない。
      const keepSelection=()=>!!desk.selected && !desk.selected.stopped;
      const background=args.background===true || keepSelection();
      const title=background ? label("openTab")+(locale==="ja"?"（背景）":" (background)") : label("openTab");
      if (!await tool.review("run",title,url.href) || !valid() || signingIn()) return refused();
      const opened=desk.add(url,job,background || keepSelection());
      if (!opened) return failed();
      for(let step=0;step<100 && !opened.state.url && opened.phase!=="failed" && tool.current();step++) await delay(40);
      if (!valid() || desk.byId(opened.key,job)!==opened) return refused();
      if (opened.phase==="failed") {opened.note("preview_open","failed");return failed();}
      opened.note("preview_open",opened.activity);
      return dataAnswer({tab:opened.key,opened:!!opened.state.url,status:opened.phase,background:desk.selected!==opened || desk.minimized});
    }
    if (action==="preview_list" || action==="preview_status") {
      if (action==="preview_list" ? !only(args,[]) : !previewRequest(action,args) || (args.tab!==undefined && !tab)) return invalid();
      const list=action==="preview_list"?desk.owned(job):tab?[tab]:[];
      const versions=list.map(item=>item.revision);
      const active=desk.selected && list.includes(desk.selected) && !desk.minimized ? desk.selected : undefined;
      const tabs=list.map(item=>{
        const selected=item===active?item.connection:undefined;
        if (!selected) return item.summary();
        const {site,profile,job,connectionID}=selected;
        return {...item.summary(),loginRequest:{site,profile,job,connectionID}};
      });
      const data={tabs,active:active?.key??null};
      const result=await shareData(tool,label("tabs"),data);
      return valid() && list.every((item,i)=>item.revision===versions[i] && desk.byId(item.key,job)===item)?result:refused();
    }
    const request=previewRequest(action,args);
    if (!request || !tab || tab.pending || tab.locked || !mine()) return invalid();
    if (action==="preview_close") {
      if (tab.activeRecording || tab.pinned || tab.protected) return invalid();
      const revision=tab.revision;
      if (!await tool.review("remove",label("closeTab"),tab.state.url??tab.origin) || !mine() ||
          tab.revision!==revision || tab.locked || tab.pinned || tab.protected || tab.activeRecording || !desk.close(tab)) return refused();
      return dataAnswer({closed:true});
    }
    const background=desk.selected!==tab || desk.minimized;
    const capture=args.image===true || action.startsWith("preview_recording_");
    if (tab.protected && (background || !["preview_navigate","preview_resize","preview_set_appearance"].includes(action))) return refused();
    if (background && capture) return [false,locale==="ja"
      ?"背面のタブは撮影・録画できません。本人が対象のタブを選び、改めて依頼するまで待ってください。"
      :"Background tabs cannot be captured or recorded. Wait for the user to select the tab and request a new capture."];
    busy=tab;
    tab.pending=true;
    tab.failure=false;
    desk.publish();
    const current=()=>mine() && !signingIn() && !tab.locked && background===(desk.selected!==tab || desk.minimized);
    const target=()=>background?tab.surface:tab.owner;
    const visible=async()=>{
      for(let step=0;step<60 && current() && (!target() || !tab.state.url);step++) await delay(40);
      const id=target();
      if (!current() || !id?.startsWith(tab.protected?"ucw-":"ucp-") || !tab.state.url) throw Error("PREVIEW_INACTIVE");
      return id;
    };
    const owner=await visible();
    const url=tab.state.url!;
    const read=(params:object)=>inspect(owner,url,params,background);
    const revision=tab.revision;
    const unchanged=()=>current() && tab.state.url===url && tab.revision===revision && tab.lastOwner===owner;
    const ready=async()=>unchanged() && await visible()===owner && unchanged() && valid();
    const reviewOperation=async(key:string,details:object=args)=>{
      const text=JSON.stringify({url,background,...details},null,2);
      return shareable(text,12_000) && unchanged() && await tool.review("run",label(key),text) && await ready();
    };
    if (action==="preview_navigate") {
      const op=request.action;
      if (tab.protected && (op!=="navigate" || inspectionUrl(request.url)?.origin!==tab.origin)) return refused();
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
        if (!unchanged() || target()!==owner) return refused();
        const response=await read(request);
        if (response.ready===true && unchanged()) return dataAnswer({ready:true});
        await delay(250);
      } while (performance.now()<end);
      return unchanged()?dataAnswer({ready:false}):refused();
    }
    if (action==="preview_act") {
      const previous=tab.references.get(String(request.selector));
      const recover=async():Promise<ToolResult>=>{
        const message="The target changed. No action was taken. Request a new snapshot and approval before acting.";
        if (!previous || !unchanged() || inspectionUrl(url)?.origin!==tab.origin) return [false,message];
        if (!await reviewOperation("readTab",{operation:"refresh references",click:false})) return refused();
        const scope={jobId:job.id,site:tab.origin,profileId:"public",expiresAt:job.inspectionUntil};
        const permitted=()=>unchanged() && Date.now()<scope.expiresAt;
        if (!permitted()) return refused();
        const list=await recoverReference(scope,url,previous,async(req,signal)=>{
          if (signal.aborted || !permitted() || req.url!==url || req.expiresAt!==scope.expiresAt) return {ok:false};
          const snapshot=await read({action:"snapshot"});
          if (signal.aborted || !permitted() || !Array.isArray(snapshot.controls)) return {ok:false};
          return {...scope,ok:true,url,controls:snapshot.controls.slice(0,25).map(reference)};
        },new AbortController().signal);
        if (!permitted()) return refused();
        // 読み直した文言や選択子を返さず、候補の番号のみ。別の操作は必ず新しい依頼にする。
        const answer=await shareData(tool,label("shareTab"),{...list,message});
        return permitted() && answer[0]?[false,answer[1]]:refused();
      };
      // 確認前は対象だけを調べる。入力文と選択する値はページに渡さない。
      const before=await read({action:"act",op:request.op,selector:request.selector});
      if (before.stale===true || previous && JSON.stringify(previous)!==JSON.stringify(reference(before.target))) return recover();
      if (!field(before.expected,4096) || !before.target || !unchanged()) return failed();
      if (!await reviewOperation("actTab",{target:before.target,operation:request})) return refused();
      const response=await read({...request,expected:before.expected});
      if (response.stale===true) return recover();
      if(response.dialogPending===true && current()) return dataAnswer({dialogPending:true,next:"Call preview_dialog. Do not repeat the action."});
      return response.done===true && current()?dataAnswer({done:true}):failed();
    }
    if (request.action==="answer") {
      const {dialog}=await read({action:"dialog"});
      if (!dialog || dialog.ticket!==args.ticket || (args.text!==undefined && dialog.kind!=="prompt") ||
          /password|secret|passcode|パスワード|暗証|認証コード/iu.test(dialog.message)) return invalid();
      if (!await reviewOperation("answerTab",{dialog,response:request})) return refused();
      const response=await read(request);
      return response.answered===true && current()?dataAnswer({answered:true}):failed();
    }
    if (args.image && tab.activeRecording) return invalid();
    if (!await reviewOperation("readTab",{operation:request,image:args.image===true})) return refused();
    const response=await read(request);
    if (!unchanged() || !shareable(JSON.stringify(response),16_000)) return refused();
    const result=args.image===true
      ?await sharePicture(tool,await screenshot(tab,owner),response,unchanged)
      :await shareData(tool,label("shareTab"),response);
    if (result[0] && unchanged() && action==="preview_snapshot" && Array.isArray(response.controls)) {
      tab.references.clear();
      for (const item of response.controls.slice(0,25)) {
        const ref=reference(item);
        if (item && (ref.tag || ref.role) && field(item.selector,512)) tab.references.set(item.selector,ref);
      }
    }
    return unchanged() && valid()?result:refused();
  };
  try {
    const result=await perform();
    succeeded=result[0];
    return result;
  } catch {
    console.warn("依頼用タブの状態または確認したページ操作を検証できませんでした");
    return failed();
  } finally {
    if (busy) {
      busy.pending=false;
      busy.failure=!succeeded;
      busy.note(action,busy.stopped?"stopped":succeeded?"ready":"failed");
    }
  }
}
