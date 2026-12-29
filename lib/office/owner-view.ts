import { getLocale, t } from "../i18n";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { targetOf } from "../routine-target";
import { loadSettings } from "../storage";
import { skillKey } from "../agent-skills";
import { mcpKey } from "../agent-mcp";
import { sharedPaths } from "../project-repositories";
import { projectRoot } from "../project-preferences";
import { arrangement, currentJobTitle, listTitle } from "./conversation-list";
import { toolGroups } from "./tool-access";
import { conversationTerminal } from "../staff-terminal";
import { displayedTerminal } from "../terminal-history";
import { workspaceChanges, workspaceFileDiff } from "../tauri";
import { agentName, stampedName } from "./agents";
import { autoLevelOf, canTakeInstruction, leadOf } from "./engine";
import { officeT } from "./i18n";
import { compareLines } from "./line-review";
import { modelLabel, staffChoice } from "./model-options";
import { containsManual, shareable } from "./shareable";
import { remember, viewReply, type Sent } from "./view-delta";
import type { Office, OfficeInput, OfficeRun } from "./types";

export interface OwnerContext {
  desk?: import("./desk/office").DeskSource;
  office: Office;
  run: OfficeRun;
  /** 手元の画面で確かめてから入れる操作を受けられるか（上に窓を開いているあいだは受けない） */
  available: boolean;
  /** PC で許可したスマホの指示を受けられるか。QR や設定の窓を開いているだけなら受ける。省略したときは available と同じ */
  reachable?: boolean;
  dispatch: (input: OfficeInput) => boolean;
  move?: import("./device-move").MoveControl;
  launch?: import("./launch-tools").LaunchHost["create"];
}
export interface Sharing {
  desk?: boolean;
  id: string;
  tail?: string;
  relay?: boolean;
  target: string;
  access?: string;
  terminal: boolean;
  notify?: boolean;
  file?: string;
}
export type DirectCommand =
  | { action:"view"; seen?:string }
  | { action:"send"; stamp:string; text:string }
  | { action:"stop"; stamp:string }
  | { action:"answer"; prompt:string; allow:boolean };
type Request = { id:string; text:string; canAnswer:boolean; approval:boolean; mark:string };
type Line = { name:string; text:string };
export function publicText(raw:unknown,limit=32000):raw is string {
  return shareable(raw,limit) && !/(?:\b(?:pass(?:word|phrase)|token|api[ _-]?key|cookie|credential|private[ _-]?key|client[ _-]?secret|authorization|secret)\b|パスワード|確認コード|暗証番号|秘密鍵|認証情報|認証コード|個人用トークン|パスフレーズ|-----BEGIN |(?:^|\s)[A-Za-z0-9+_=-]{40,}|https?:\/\/\S+[?#]\S+)/iu.test(raw);
}
/** 相手に見せてよい文かの判定。UNICREW の外を通る渡し方は publicText（鍵の話をしている文も伏せる）を使う。
 *  PC で許可した本人のスマホへ暗号化して送る中継だけは、鍵やパスワードの値に見えるものを伏せる shareable を使う。 */
export type Visible=(raw:unknown,limit?:number)=>raw is string;
const filtered = (visible:Visible,raw:string,max:number,instead=t("devices.hidden")) => visible(raw,200000) ? raw.slice(0,max) : instead;
/** 別のPCへ移すときに送る題（本人が付けた題を先に。無ければ前からの題）。確認の画面と送る中身で同じものを使う */
export function moveTitle(office:Office) {
  return (office.userTitle?.trim()||office.name).trim();
}
/** この PC の一覧と会話の見出しに出ている題。スマホにも同じものを出す */
export function shownTitle(office:Office,run:OfficeRun) {
  return listTitle(office,{job:currentJobTitle(run)})??officeT("project.new",getLocale());
}
export function ownerTarget(office:Office) {
  const key=targetOf(office);
  if (!key || !leadOf(office)) return "";
  // 個別指示を含む照合用の情報はこの画面のメモリの中だけ。別端末の応答に含めない。
  const bound=[key,office.createdAt,autoLevelOf(office),office.departments,
    office.staff.map(s=>[s.id,s.deptId,s.taskKind,s.lead,s.manual,s.provider,s.model,staffChoice(s),...(s.cliProfile===undefined?[]:[s.cliProfile])])];
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(bound))));
}
// 共有を始めた時と、その後の表示の更新・操作・再接続のたびに、実際に効く設定を照合する。
export function ownerAccess(office:Office) {
  const s=loadSettings();
  const links=arrangement(office);
  if(s.authMode!=="subscription"||links.failed)return "";
  const groups=toolGroups(s,s,{attended:true,lead:true,delegated:true,workspace:true,structured:true,paired:true});
  const access=[...new Set(office.staff.map(staff=>staff.provider))].map(provider=>
    [provider,skillKey(office,provider),mcpKey(office,provider)]);
  if(access.some(row=>row.includes(null)))return "";
  const keys=[groups,access,s.settingsTools,s.workspaceTools,s.conversationJson,s.mcpApps,
    s.codexWsl,s.claudeConnection,s.codexSpeed,s.userDisplayName,s.jobTokenBudget,
    sharedPaths(projectRoot(office)),links.value.pull,links.value.links];
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(keys))));
}

export function safePath(path:string) {
  return publicText(path,512) && !/(?:^|[/\\])(?:\.{1,2}|\.git|\.env[^/\\]*|\.npmrc|\.ssh|\.aws|secrets?|credentials?|id_rsa|id_ed25519)(?:$|[/\\.])|\.(?:pem|key|pfx|p12|kdbx)$/i.test(path);
}
export async function fileCandidates(office:Office) {
  if(!office.workspace)return [];
  const changes=await workspaceChanges(office.workspace);
  return changes.files.filter(x=>!x.binary && safePath(x.path)&&(!x.old_path||safePath(x.old_path))).map(x=>x.path);
}
async function changes(office:Office,path:string,visible:Visible) {
  if(!office.workspace || !safePath(path) || containsManual(office,path))return "";
  try {
    if (!(await fileCandidates(office)).includes(path)) return "";
    const diff=await workspaceFileDiff(office.workspace,path);
    if (diff.binary || diff.too_large || diff.modified.length+diff.original.length>120000||
        containsManual(office,diff.modified)||containsManual(office,diff.original)) return t("devices.hidden");
    const entries=compareLines(diff.original,diff.modified).rows.filter(r=>!r.same).slice(0,250)
      .flatMap(r=>[...(r.before?["- "+r.before.text]:[]),...(r.after?["+ "+r.after.text]:[])]);
    return [path,...entries.map(line=>line.trim().length>1?filtered(visible,line,800):line)].join("\n").slice(0,16000);
  } catch(error) {
    console.warn("共有中の変更を読み取れませんでした",error instanceof Error?error.name:"file");
    return t("devices.noDiff");
  }
}
function toolName(value:string,visible:Visible){
  // 一部のAIは表示名の後ろに実行するコマンドや検索語を付けて返す。
  const name=value.split(/[\s:({]/,1)[0];
  return /^[A-Za-z][A-Za-z0-9_.-]{0,80}$/.test(name)&&visible(name)?name:t("devices.hidden");
}
const reachable=(context:OwnerContext)=>context.reachable??context.available;
export function deskQuestion(office:Office,run:OfficeRun,visible:Visible):Request|undefined {
  const permission=run.permissions[0];
  const approval=permission?null:run.approval;
  const first=permission??approval;
  if(!first)return;
  const text=permission?permission.text:[approval?.title,approval?.body].filter(Boolean).join("\n");
  const staff=office.staff.find(s=>s.id===first.staffId);
  const who=[agentName(office,staff),permission?toolName(permission.toolName,visible):""].filter(Boolean).join(" · ");
  const canAnswer=!!staff&&visible(text,5500)&&!containsManual(office,text)&&
    (permission?!permission.toolName.startsWith("mcp__")&&!permission.questions&&permission.complete===true:!!approval&&!approval.file);
  return {id:first.id,approval:!!approval,canAnswer,text:who+"\n"+(canAnswer?text:t("devices.onPc")),
    mark:JSON.stringify([first.id,first.staffId,first.at,permission?.requestId,permission?.toolName,canAnswer,text])};
}
export function conversationExcerpt(office:Office,run:OfficeRun,visible:Visible=publicText) {
  const lead=leadOf(office);
  // 1つの発言を丸ごと伏せるときは、何があって伏せたかを書く。
  const secret=t("devices.hiddenLine"), manual=t("devices.hiddenManual");
  const lines:Line[]=[];
  let space=40000;
  for(let i=run.log.length-1;i>=0&&lines.length<60&&space>0;i--){
    const row=run.log[i];
    if (row.kind==="system" || row.workOnly || !row.text.trim())continue;
    const name=row.kind==="boss"?t("devices.you"):filtered(visible,stampedName(row.agent,agentName(office,lead)),90);
    const text=row.privateQuote||containsManual(office,row.text)?manual:filtered(visible,row.text,Math.min(9000,space),secret);
    lines.push({name,text});
    space-=text.length;
  }
  lines.reverse();
  const runtime=lead&&run.staff[lead.id];
  const tools=runtime?Object.values(runtime.tools??{}).slice(-16).map(item=>toolName(item.name,visible)):[];
  const recent=run.log.slice(-15).reduce((n,row)=>n+(row.work?.total??0),0);
  // 途中で切れた鍵などの断片を見せないよう、書いている最終行を保留する。
  const draft=runtime?.draft??"";
  const complete=draft.slice(0,Math.max(0,draft.lastIndexOf("\n")));
  if (complete.trim() && run.busy) lines.push({name:agentName(office,lead),
    text:containsManual(office,draft)?manual:filtered(visible,complete,8000,secret)});
  if(recent)tools.unshift(t("devices.recentTools",{n:recent}));
  const last=run.log.at(-1);
  const problem=last?.kind==="system"&&!run.busy&&(last.agentStopped||last.failure)?
    (["login","limit","model","network","missing"].includes(last.failure??"")?last.failure:"stopped"):undefined;
  const title=shownTitle(office,run);
  return {title:containsManual(office,title)?t("devices.hidden"):filtered(visible,title,90),lines,tools,problem};
}

export class RemoteView {
  private stamp="";
  private fingerprint="";
  private prompt="";
  private pending?:Request;
  private sent?:Sent;
  constructor(private readonly visible:Visible=publicText){}
  invalidate(){this.stamp="";this.fingerprint="";this.prompt="";this.pending=undefined}
  private mark(context:OwnerContext){
    const {run,office}=context;
    const tail=run.log[run.log.length-1];
    return JSON.stringify([ownerTarget(office),reachable(context),run.busy,run.log.length,tail?.id,tail?.at,tail?.text,
      run.pending?.length,run.permissions.map(x=>x.id),run.approval?.id,run.interruption]);
  }
  // 相手の端末が前回の表示を持っていれば、変わった所だけを返す。
  async read(context:OwnerContext,scope:Sharing,seen?:string):Promise<object> {
    const view=await this.snapshot(context,scope);
    if(!view.ok){this.sent=undefined;return view}
    const next=remember(view),before=this.sent;
    this.sent=next;
    return viewReply(next,before,seen);
  }
  async snapshot(context:OwnerContext,scope:Sharing) {
    const {office,run}=context, open=reachable(context);
    if (!scope.target || ownerTarget(office)!==scope.target || run.officeId!==office.id) return {ok:false as const};
    const lead=leadOf(office)!;
    const owner=scope.terminal?conversationTerminal(office,lead):null;
    const shown=owner?displayedTerminal(owner):undefined, output=shown?.text;
    const request=deskQuestion(office,run,this.visible);
    const mark=this.mark(context);
    if(this.fingerprint!==mark || !this.stamp) {
      this.invalidate();
      this.fingerprint=mark;
      this.stamp=crypto.randomUUID();
    }
    if(request?.mark!==this.pending?.mark)this.prompt=crypto.randomUUID();
    this.pending=request;
    const choice=staffChoice(lead);
    const agent=[(choice&&modelLabel(choice))||agentName(office,lead),officeT(`auto.level.${autoLevelOf(office)}`,getLocale())].join(" · ");
    return {ok:true as const,stamp:this.stamp,...conversationExcerpt(office,run,this.visible),agent,
      canSend:open&&!request&&canTakeInstruction(run,office),running:open&&run.busy&&!request,
      // 送れない理由。確認を待っているあいだは question が理由になる。
      hold:!open?"pc" as const:!request&&!canTakeInstruction(run,office)?"later" as const:undefined,
      question:request?{id:this.prompt,text:request.text,canAnswer:request.canAnswer&&open}:undefined,
      terminal:output&&(shown?.hidden||containsManual(office,output))?t("devices.hidden"):output?output.split("\n").map(line=>line.trim()?filtered(this.visible,line,2000):"").join("\n"):undefined,
      diff:scope.file?await changes(office,scope.file,this.visible):undefined};
  }
  act(context:OwnerContext,msg:Exclude<DirectCommand,{action:"view"}>) {
    const {run,office}=context;
    if(!reachable(context) || run.officeId!==office.id || !this.stamp || this.fingerprint!==this.mark(context)) return false;
    const request=deskQuestion(office,run,this.visible);
    let input:OfficeInput;
    const at=Date.now();
    if(msg.action==="answer"){
      if(!request?.canAnswer || !msg.prompt || msg.prompt!==this.prompt || request.mark!==this.pending?.mark || typeof msg.allow!=="boolean")return false;
      input=request.approval?{t:"approve",approvalId:request.id,ok:msg.allow,comment:"",at}:{t:"permission",askId:request.id,allow:msg.allow,at};
    }else{
      if(request || msg.stamp!==this.stamp)return false;
      if(msg.action==="send"&&canTakeInstruction(run,office)&&this.visible(msg.text,4000)&&!/^\s*\//.test(msg.text)){
        input={t:"boss",text:msg.text.trim(),at};
      }else if(msg.action==="stop"&&run.busy)input={t:"stop",at};
      else return false;
    }
    this.invalidate();
    return context.dispatch(input);
  }
}
