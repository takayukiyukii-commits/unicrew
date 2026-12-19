import {t} from "../i18n";
import {sameConversations} from "../worktree-cleanup";
import {arrangement,keepReceipt,reviseAll,tagKey,validTopic,type Arrangement,type Revision} from "./conversation-list";
import {isTicket} from "./device-receipt";
import {linkAction} from "./link-tools";
import {containsManual} from "./shareable";
import {loadOffices} from "./store";
import {changeTopic} from "./topic-group";
import {invalid,refused,shareData,type ToolResult} from "./tool-review";
import type {Office} from "./types";
import {only,sameMembers,shareable,threadTarget,visibleName,type WorkspaceTool} from "./workspace-scope";

export type GroupThread = {office:Office; snapshot:string|null};
const whole = (before:Office[])=>sameConversations(before,loadOffices());
const label = (o:Office,value:string) => containsManual(o,value) ? "[withheld]" : visibleName(value);

// 整理だけに使える番号。他のプロジェクトの本文・作業場所・個別設定を操作する権限は付けない。
export async function groupList(tool:WorkspaceTool, members:Office[],offset:number):Promise<ToolResult> {
  const offices=loadOffices();
  const page=offices.slice(offset,offset+20);
  const handles=new Map<string,GroupThread>();
  const conversations=page.map(o=>{
    const r=arrangement(o);
    if (r.failed) return null;
    const thread=o.id===tool.office.id?"current":"g-"+crypto.randomUUID();
    handles.set(thread,{office:o,snapshot:r.raw});
    return {thread,title:label(o,o.name),inProject:members.some(m=>m.id===o.id),
      topic:r.value.topic&&label(o,r.value.topic),groupId:r.value.group?.id};
  });
  if (conversations.includes(null) || !sameMembers(tool,members)) return invalid();
  const result=await shareData(tool,t("topic.reviewList",undefined,tool.locale),{conversations,
    nextOffset:offices.length>offset+20?offset+20:null,groupOnly:true});
  if(!result[0] || !sameMembers(tool,members)||!whole(offices)||
    [...handles.values()].some(({office,snapshot})=>{
      const r=arrangement(office);return r.failed||r.raw!==snapshot;
    })) return refused();
  const slots=tool.scope.groups??=new Map();
  for(const [k,v] of handles) if(k!=="current")slots.set(k,v);
  return result;
}

export async function groupAction(tool:WorkspaceTool, members:Office[]):Promise<ToolResult>{
  const args=tool.call.arguments;
  if(args.environmentId!==undefined)return linkAction(tool,members);
  if(!only(args,["threads","topic","clear","groupId"])) return invalid();
  const {threads,topic,clear,groupId}=args;
  if(!Array.isArray(threads)||!threads.length||threads.length>12||threads.some(k=>typeof k!=="string")||
    new Set(threads).size!==threads.length || (clear!==undefined&&typeof clear!=="boolean"))return invalid();
  const name=clear?undefined:topic;
  if(clear ? (topic!==undefined||groupId!==undefined) : !validTopic(name)||!shareable(name,32)||
      (groupId!==undefined&&!isTicket(groupId)))return invalid();
  const all=loadOffices();
  const picked:{thread:string;member:Office;before:Revision}[]=[];
  for(const thread of threads) {
    const seen=tool.scope.groups?.get(thread);
    const member=seen?all.find(o=>o.id===seen.office.id):threadTarget(tool,thread,members);
    if(!member || (seen&&!sameConversations([seen.office],[member])) || label(member,member.name)==="[withheld]")return invalid();
    const before=arrangement(member);
    if(before.failed || (seen&&seen.snapshot!==before.raw) ||
        (before.value.topic&&label(member,before.value.topic)==="[withheld]") ||
        (typeof name==="string" && (containsManual(member,name)||containsManual(tool.office,name)||
          before.value.topic && tagKey(name)!==tagKey(before.value.topic))))return invalid();
    picked.push({thread,member,before});
  }
  if(new Set(picked.map(p=>p.member.id)).size!==threads.length)return invalid();
  const ids=new Set(picked.flatMap(p=>p.before.value.group?[p.before.value.group.id]:[]));
  if(typeof groupId==="string"){
    if(!all.some(o=>arrangement(o).value.group?.id===groupId))return invalid();
    ids.add(groupId);
  }
  if(!clear&&ids.size>1)return invalid();
  const id=clear?undefined:[...ids][0]??crypto.randomUUID();
  const compatible=()=>!id||typeof name==="string"&&all.every(o=>{
    const r=arrangement(o);
    return r.value.group?.id!==id || tagKey(r.value.topic??"")===tagKey(name);
  });
  if (!compatible()) return invalid();
  const changes=picked.map(({before})=>{
    const group=id===before.value.group?.id ? before.value.group : id ? {id}:undefined;
    const value:Arrangement=changeTopic(before.value,typeof name==="string"?name:undefined,group);
    return {before,value};
  });
  const review=picked.map(({thread,member,before})=>({thread,title:member.name,
    inProject:members.some(o=>o.id===member.id),before:before.value.topic??"—",after:name??"—",
    previousGroup:before.value.group?.id,groupId:id}));
  if(!await tool.review("change",t("toolReview.organize",undefined,tool.locale),JSON.stringify(review,null,2))||
      !sameMembers(tool,members)||!whole(all)||!compatible())return refused();
  const result=reviseAll(changes);
  if(!result)return refused();
  keepReceipt({changes:result,unfolded:[]});
  for(const {thread} of picked) tool.scope.groups?.delete(thread);
  return [true,JSON.stringify({changed:result.length,groupId:id})];
}
