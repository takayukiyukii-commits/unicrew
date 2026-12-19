import { githubReview } from "../tauri";
import { sameReview,type ReviewPage } from "./github-review";
import { getTopic,topicKey,topicState,type Topic,type TopicKey,type TopicKind,type TopicSource } from "./github-topic";
import { dataAnswer,refused,shareData,type ToolResult } from "./tool-review";
import { integer,shareable,type WorkspaceTool } from "./workspace-scope";
import { t } from "../i18n";

export type Args=Record<string,unknown>;
export type ReadStamp={source:string;revision:string;head:string|null;page?:ReviewPage;available:boolean};
export type Session={
  tool:WorkspaceTool;source:TopicSource;
  valid:()=>boolean;
  title:(key:string)=>string;
  confirm:(purpose:"run"|"send"|"change"|"remove",key:string,data:object)=>Promise<boolean>;
};
export const sourceId=(source:TopicSource)=>JSON.stringify([source.workspace,source.branch,source.head,source.project.repo,source.project.searchBranch]);
export const selectTopic=(repo:string,kind:TopicKind,args:Args)=>
  args.url!==undefined && args.number!==undefined?undefined:topicKey(repo,kind,args.url??args.number);
export function makeSession(tool:WorkspaceTool,source:TopicSource,valid:()=>boolean):Session{
  const title=(key:string)=>t("toolReview."+key,undefined,tool.locale);
  return {tool,source,valid,title,confirm:async(purpose,key,data)=>{
    const text=JSON.stringify({repository:source.project.repo,branch:source.branch,head:source.head,...data},null,2);
    return shareable(text,12000) && valid() && await tool.review(purpose,title(key),text) && valid();
  }};
}
export function textField(s:unknown,max:number,multi=false):s is string {
  return shareable(s,max) && !/[\t\r]/.test(s) && (multi || !s.includes("\n"));
}
// 長文は全文で除外を判定してから抜粋する。非表示の行や署名を切り分けて共有しない。
export function excerpt(raw:string,max:number,offset=0){
  if(raw==="") return "";
  if (!shareable(raw,2*1024*1024)) return "[withheld]";
  const part=raw.slice(offset,offset+max);
  return part+(raw.length>offset+max?"…":"");
}
export function topicData(topic:Topic,page:ReviewPage|undefined,offset=0){
  const s=topic.subject;
  const body=excerpt(s.body,1450,offset);
  const threads=page?.data.subject.threads;
  const notes=(list:typeof s.comments|null)=>list?{
    total:list.totalCount,recent:list.nodes.slice(-3).map((v)=>({author:v.author?.login,
      ...(v.state && {state:v.state}),body:excerpt(v.body,220)}))
  }:undefined;
  const checks=[...topic.checks].sort((a,b)=>Number(b.state==="failed")-Number(a.state==="failed"));
  const data={url:s.url,title:excerpt(s.title,200),state:topicState(topic),author:s.author?.login,body,
    ...(body!=="[withheld]" && s.body.length>offset+1450 && {nextOffset:offset+1450}),
    labels:s.labels.nodes.slice(0,10).map((v)=>excerpt(v.name,60)),assignees:s.assignees.nodes.slice(0,10).map((v)=>v.login),
    comments:notes(s.comments),related:s.related?.nodes.slice(0,8).map((v)=>v.url),reviews:notes(s.reviews),
    canProposeUpdates:topic.changesAvailable,updatedAt:s.updatedAt,
    ...(s.headRefOid && {head:s.headRefOid,base:s.baseRefName,branch:s.headRefName,review:s.reviewDecision,
      mergeable:s.mergeable,autoMerge:!!s.autoMergeRequest,inQueue:!!s.mergeQueueEntry,rollup:topic.rollup,
      totalChecks:topic.totalChecks,checks:checks.slice(0,16).map((v)=>({...v,name:excerpt(v.name,64)})),
      threads:threads?.nodes.map((v)=>({id:v.id,path:excerpt(v.path,180),line:v.line,outdated:v.isOutdated,
        resolved:v.isResolved,last:excerpt(v.comments.nodes.at(-1)?.body??"",220)})),
      nextCursor:threads?.pageInfo.hasNextPage?threads.pageInfo.endCursor:undefined})};
  if (dataAnswer(data)[0]) return data;
  return {...data,comments:undefined,reviews:undefined,related:undefined,checks:data.checks?.slice(0,6),truncated:true};
}

export async function share(session:Session,data:object):Promise<ToolResult>{
  const text=JSON.stringify(data);
  if (!session.valid() || !shareable(text,16000)) return refused();
  const answer=await shareData(session.tool,session.title("githubShare"),data);
  return session.valid()?answer:refused();
}

export async function readSelected(session:Session,key:TopicKey,offset:number,after:string|null){
  const {tool,source,valid}=session;
  const topic=await getTopic(source,key);
  if (!valid() || !integer(offset,0,Math.max(0,topic.subject.body.length))) return refused();
  const s=topic.subject;
  const target={number:key.number,head:s.headRefOid,after};
  let page:ReviewPage|undefined;
  if(key.kind==="pull"){
    const data=await githubReview(source,source.project,target);
    if (!valid() || data.subject.id!==s.id || data.viewer!==topic.viewer || data.subject.updatedAt!==s.updatedAt ||
        !sameReview(data,source.project,target)) return refused();
    page={target,data,history:[]};
  }
  const answer=await share(session,topicData(topic,page,offset));
  if(answer[0] && valid()){
    const reads=tool.scope.github??=new Map<string,ReadStamp>();
    reads.set(s.url.toLowerCase(),{source:sourceId(source),revision:topic.revision,head:s.headRefOid,page,available:topic.changesAvailable});
  }
  return answer;
}
