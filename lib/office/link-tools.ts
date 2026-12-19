import { t } from "../i18n";
import { loadSettings } from "../storage";
import { activePeer, isTicket } from "./device-move";
import { prepareTopic, proposeTopic } from "./device-topic";
import { proposeDevice } from "./device-transfer";
import { invitePeer, listPeers, ownerContext, ownerStatus, removePeer, showTransfer, type LinkedPC } from "./owner-link";
import { ownerTarget, publicText } from "./owner-view";
import { refused, invalid, shareData, type ToolResult } from "./tool-review";
import { only, sameMembers, type WorkspaceTool } from "./workspace-scope";
import type { Office } from "./types";

export const LINK_ACTIONS=["environment_links","environment_link","environment_unlink","thread_handoff"];
const samePeer=(a:LinkedPC,b:LinkedPC)=>a.id===b.id&&a.label===b.label&&a.available===b.available&&a.link===b.link&&a.state===b.state;

export async function linkAction(tool:WorkspaceTool,members:Office[]):Promise<ToolResult>{
  const {scope,call:{action,arguments:args},office,locale}=tool;
  const target=ownerTarget(office);
  const host=ownerStatus().profile?.host;
  const label=(key:string)=>t("linkTools."+key,locale);
  const signed=()=>{
    const {profile,busy,source}=ownerStatus();
    const current=ownerContext();
    return !!target&&!!profile&&!busy&&(profile.phase==="live"||profile.phase==="paired")&&
      source?.target===target&&current?.office.id===office.id&&profile.host===host&&!current.run.deviceMove&&
      tool.settings().linkTools===true&&loadSettings().linkTools===true&&sameMembers(tool,members);
  };
  const group=action==="thread_group"&&args.environmentId!==undefined;
  if((!group&&!LINK_ACTIONS.includes(action))||!isTicket(host)||!signed()||!tool.staff.lead)return refused();
  if(!only(args,group?["environmentId","threads","topic","groupId"]:action==="environment_links"?[]:["environmentId"]))return invalid();
  try{
    if(action==="environment_links"){
      const all=await listPeers();
      if(!signed()||!Array.isArray(all)||all.length>8)return refused();
      const peers=new Map<string,LinkedPC>();
      const visible=all.flatMap(pc=>{
        if(!publicText(pc.label,40)||!isTicket(pc.id))return [];
        const handle="pc-"+crypto.randomUUID().slice(0,12);
        peers.set(handle,pc);
        return [{environmentId:handle,name:pc.label,sharing:pc.available,
          state:activePeer(pc)?"connected":pc.link?"pending":"not connected"}];
      });
      const result=await shareData(tool,label("list"),{devices:visible});
      if(!result[0]||!signed())return refused();
      const seen=await listPeers();
      if(!signed()||seen.length!==all.length||!all.every(p=>seen.some(v=>samePeer(v,p))))return refused();
      scope.links={host,peers};
      return result;
    }
    if(scope.linkAsked)return refused();
    const handle=args.environmentId;
    const p=scope.links?.host===host&&typeof handle==="string"?scope.links.peers.get(handle):undefined;
    if(!p&&(action!=="thread_handoff"||handle!==undefined))return invalid();
    const current=async()=>signed()&&(!p||(await listPeers()).some(v=>samePeer(v,p)))&&signed();
    if(!await current())return refused();
    const text=p?p.label+"\n\n":"";
    if(group){
      const {threads,topic,groupId}=args;
      if(!p||!Array.isArray(threads)||threads.length!==1||threads[0]!=="current"||
         typeof topic!=="string"||groupId!==undefined&&!isTicket(groupId))return invalid();
      const plan=prepareTopic(p,topic,groupId);
      if(!plan)return invalid();
      scope.linkAsked=true;
      const review=text+t("deviceTopic.pair",{name:topic,id:plan.group.slice(0,8),chat:office.name},locale)+
        "\n\n"+t("deviceTopic.propose",undefined,locale);
      if(!await tool.review("change",t("deviceTopic.title",undefined,locale),review)||!await current()||
         !proposeTopic(plan))return refused();
      return [true,"Pending. The user can review the topic on both PCs. Nothing has been sent or grouped yet. End this turn and wait for the user."];
    }
    if(action==="thread_handoff"){
      if(p&&!activePeer(p))return invalid();
      scope.linkAsked=true;
      if(!await tool.review("change",label("move"),text+label("helpSend"))||!await current())return refused();
      if(!proposeDevice(office.id,p?.id))return refused();
      return [true,"The user can choose a PC and review the transfer after this reply. No conversation has been sent. End the turn and wait for the user."];
    }
    if(!p)return invalid();
    const pair=action==="environment_link";
    if(pair?(!p.available||p.link):!p.link)return invalid();
    scope.linkAsked=true;
    if(!await tool.review(pair?"change":"remove",label(pair?"link":"unlink"),text+label(pair?"verify":"status"))||
       !await current())return refused();
    const done=await (pair?invitePeer(p):removePeer(p));
    showTransfer();
    if(!done)return [false,"The requested operation could not be confirmed. Ask the user to check their devices. Do not retry."];
    return [true,pair?"Connection requested. Only the user can verify and allow it on the other PC. No verification codes are available.":
      "The PC link was revoked. Conversations were kept."];
  }catch(error){
    console.warn("自分のPCの接続状態を確認できませんでした",error instanceof Error?error.name:"connection");
    return refused();
  }
}
