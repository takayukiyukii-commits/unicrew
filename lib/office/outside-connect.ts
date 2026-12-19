// 外部のアプリを同じ端末で接続する。接続の内容・確認番号・本文は保存しない。
import { ownerContext, ownerStatus, verifyLimits } from "./owner-link";
import {
  boundTo, deliverOutside, outsideGrant, outsideReview, outsideStatus,
  type ExternalRequest, type OutsideGrant,
} from "./outside-review";

type Message=ExternalRequest|{kind:"closed";session_id:string};
type Attachment={ id:string; manifest:unknown };
type Preview=NonNullable<ReturnType<typeof outsideReview>>;
interface State {
  open:boolean;
  working?:boolean;
  attached?:Attachment;
  paired?:boolean;
  control?:boolean;
  pending?:{request:ExternalRequest;preview:Preview};
  waiting?:boolean;
  note?:"failed"|"ended"|"declined"|"answered"|"wrong"|"unknown"|"changed"|"late"|"notReady";
}
const initial:State={open:false};
const listeners=new Set<()=>void>();
let state=initial;
let current:{id:string;grant:OutsideGrant;stop:()=>void;end:number}|undefined;
let starting=false;
const context=()=>ownerStatus().share||ownerStatus().profile?.limits?.outside===false?undefined:ownerContext();
function publish(next:State) {
  state=next;
  for(const listener of listeners)listener();
}
export const outsideSnapshot=()=>state;
export function watchOutside(listener:()=>void) {
  listeners.add(listener);
  return ()=>{listeners.delete(listener)};
}
export function showOutside() {publish({...state,open:true})}
export function hideOutside() {publish({...state,open:false})}
async function command(id:string,review:Record<string,unknown>) {
  const {invoke}=await import("@tauri-apps/api/core");
  await invoke("outside_mcp_review",{id,review});
}
function clear(note:State["note"]) {
  const prev=current;
  current=undefined;
  prev?.stop();
  publish({open:state.open,note});
}
async function close(id:string) {
  try { await command(id,{action:"stop"}); }
  catch { console.warn("端末内の接続は既に切れたか、停止の確認が取れませんでした"); }
}
export function endOutside(note:State["note"]="ended") {
  const id=current?.id;
  clear(note);
  if(id)void close(id);
}
export async function openOutsideConnection(control:boolean) {
  if(starting||current||state.working)return;
  const ctx=context(),grant=outsideGrant(ctx,control);
  if(!ctx?.available||!grant){publish({...state,note:"notReady"});return}
  starting=true;
  publish({open:true,working:true});
  let remove:(()=>void)|undefined;
  let attachment:Attachment|undefined;
  try {
    await verifyLimits();
    if(!boundTo(grant,context())||!state.open)throw new Error("expired");
    const {listen}=await import("@tauri-apps/api/event");
    remove=await listen<Message>("outside-mcp://request",event=>void receive(event.payload));
    const {invoke}=await import("@tauri-apps/api/core");
    const start=Date.now();
    attachment=await invoke<Attachment>("outside_mcp_start",{control});
    if(!attachment?.id||!attachment.manifest||!boundTo(grant,context())||!state.open)throw new Error("expired");
    const unsubscribe=remove;
    const tick=window.setInterval(()=>{
      const share=current;
      if(!share)return;
      if(Date.now()>=share.end||(!state.paired&&Date.now()>=start+120000)||!boundTo(share.grant,context()))endOutside();
      else if(state.pending&&Date.now()>=state.pending.request.expires_at&&!state.working){
        publish({...state,pending:undefined,note:"late"});
      }
    },1000);
    current={id:attachment.id,grant,end:start+1800000,stop:()=>{unsubscribe();window.clearInterval(tick)}};
    publish({open:true,attached:attachment,control,paired:false});
  } catch {
    remove?.();
    if(attachment?.id)void close(attachment.id);
    publish({open:state.open,note:"failed"});
  } finally {starting=false}
}
export async function confirmOutside(code:string) {
  const active=current;
  if(!active||state.working||state.paired||!/^\d{6}$/.test(code))return;
  publish({...state,working:true,note:undefined});
  try {
    await command(active.id,{action:"confirm",code});
    if(current===active)publish({...state,working:false,paired:true});
  }catch {
    if(current===active)publish({...state,working:false,note:"wrong"});
  }
}

async function receive(call:Message) {
  const active=current;
  if(!active||active.id!==call.session_id)return;
  if(call.kind==="closed"){clear(state.working?"unknown":"ended");return}
  if(call.kind!=="conversation_tool")return;
  const key=call.request_id;
  const stillHere=()=>current===active&&state.paired&&Date.now()<call.expires_at;
  let details:Preview|undefined;
  try{
    if(stillHere()&&!state.pending&&call.expires_at<=Date.now()+91000) {
      const until=Math.min(call.expires_at-10000,Date.now()+30000);
      if(call.action==="thread_wait") {
        publish({...state,waiting:true,note:undefined});
        while(stillHere()&&Date.now()<until) {
          const snapshot=context();
          if(!snapshot||!snapshot.available||!boundTo(active.grant,snapshot)||outsideStatus(snapshot)!=="working")break;
          await new Promise<void>(resolve=>window.setTimeout(resolve,500));
        }
      }
      const ctx=context();
      if(ctx&&stillHere()){
        const id=crypto.randomUUID().replaceAll("-","").slice(0,24);
        details=outsideReview(ctx,active.grant,call,id);
      }
    }
    if(current!==active)return;
    if(!details) {
      await command(active.id,{action:"reply",request:key,ok:false,text:""});
      if(current===active)publish({...state,waiting:false,note:"declined"});
      return;
    }
    // 外部の要求が作業中のキー入力を横取りしないよう、閉じている画面は自動で開かない。
    publish({...state,waiting:false,note:undefined,pending:{request:call,preview:details}});
  }catch{
    if(current===active)endOutside("failed");
  }
}

export async function answerOutside(allow:boolean) {
  const active=current, pending=state.pending;
  if(!active||!pending||state.working||!state.paired||!state.open)return;
  const {request:call,preview}=pending;
  const request=call.request_id;
  publish({...state,working:true,note:undefined});
  let acted=false;
  try {
    if(allow) {
      // 別の窓からの操作・キャンセル済み・二重クリックを端末側で先に拒否する。
      await command(active.id,{action:"claim",request});
      if(current!==active||pending!==state.pending)return;
      const ctx=context();
      acted=!!ctx&&state.open&&deliverOutside(ctx,active.grant,call,preview,Date.now());
    }
    await command(active.id,{action:"reply",request,ok:acted,text:acted?preview.output:""});
    if(current===active)publish({...state,pending:undefined,working:false,note:acted?"answered":allow?"changed":"declined"});
  }catch {
    if(current===active)endOutside(acted?"unknown":"late");
  }
}
