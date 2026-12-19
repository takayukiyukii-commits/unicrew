import { githubProject, workspaceStatus, type GitHubProject, type GitHubSource } from "../tauri";
import type { ActionsJob, ActionsLog, CheckState } from "./github";
import type { Office } from "./types";

export type TopicKind="issue"|"pull";
export type TopicKey={kind:TopicKind;number:number};
export type TopicSource=GitHubSource & {project:GitHubProject};
type Nodes<T>={totalCount:number;nodes:T[]};
type Note={author:{login:string}|null;body:string;updatedAt:string;state:string|null};
export type Topic={
  revision:string;viewer:string;changesAvailable:boolean;
  subject:{
    kind:"Issue"|"PullRequest";number:number;id:string;url:string;title:string;body:string;updatedAt:string;
    closed:boolean;viewerCanUpdate:boolean;author:{login:string}|null;labels:Nodes<{name:string}>;assignees:Nodes<{login:string}>;
    comments:Nodes<Note>;reviews:Nodes<Note>|null;merged:boolean|null;mergedAt:string|null;
    related?:Nodes<{number:number;url:string}>|null;
    isDraft:boolean|null;isCrossRepository:boolean|null;baseRefName:string|null;headRefName:string|null;
    baseRefOid:string|null;headRefOid:string|null;mergeable:string|null;reviewDecision:string|null;
    autoMergeRequest:{enabledAt:string}|null;mergeQueueEntry:{id:string}|null;
  };
  checks:{name:string;state:CheckState;job:ActionsJob|null}[];totalChecks:number;rollup:string|null;
};
export type TopicChange=
  | {action:"createIssue";title:string;body:string}
  | {action:"comment";body:string}
  | {action:"state";closed:boolean}
  | {action:"createPull";title:string;body:string;base:string;draft:boolean}
  | {action:"updatePull";title?:string;body?:string}
  | {action:"merge";mode:"now"|"auto"|"queue";method?:"merge"|"squash"|"rebase";removeAgentCredits?:true}
  | {action:"rerun";job:ActionsJob};
export function topicPath(repo:string,key:TopicKey){
  return "https://github.com/"+repo+"/"+(key.kind==="issue"?"issues":"pull")+"/"+key.number;
}
export function topicKey(repo:string,kind:TopicKind,value:unknown):TopicKey|undefined{
  const number=typeof value==="number"?value:typeof value==="string"?Number(value.split("/").at(-1)):NaN;
  if (!Number.isSafeInteger(number) || number<=0 || number>2147483647) return;
  const key={kind,number};
  if (typeof value==="string" && value.toLowerCase()!==topicPath(repo,key).toLowerCase()) return;
  return key;
}

export async function topicSource(office:Office):Promise<TopicSource|undefined>{
  if(!office.workspace || office.parkedWorktree) return;
  const {history}=await workspaceStatus(office.workspace);
  const expected=office.worktree?.branch ?? office.localBranch?.current;
  if (!history?.branch || !history.commits[0]?.id || (expected && history.branch!==expected)) return;
  const source={workspace:office.workspace,branch:history.branch,head:history.commits[0].id};
  const project=await githubProject(source);
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(project.repo)) return;
  return {...source,project};
}
export async function getTopic(source:TopicSource,key:TopicKey):Promise<Topic>{
  const {invoke}=await import("@tauri-apps/api/core");
  const topic=await invoke<Topic>("github_topic",{source,kind:key.kind,number:key.number});
  const item=topic.subject;
  if (item.number!==key.number || item.kind!==(key.kind==="issue"?"Issue":"PullRequest") ||
      item.url.toLowerCase()!==topicPath(source.project.repo,key).toLowerCase() || !/^[a-f0-9]{64}$/.test(topic.revision) ||
      (key.kind==="pull" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(item.headRefOid??""))) throw Error("GITHUB_SUBJECT_CHANGED");
  return topic;
}
export async function getJobLog(source:TopicSource,number:number,revision:string,job:ActionsJob){
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<ActionsLog>("github_topic_log",{source,number,revision,job});
}
export async function changeTopic(source:TopicSource,change:TopicChange,target:(TopicKey&{revision:string})|null,english:boolean,expires:number){
  const {invoke}=await import("@tauri-apps/api/core");
  return invoke<{sent:boolean;url?:string;number?:number;run?:string}>("github_topic_change",{request:{source,change,target,expires},english});
}
export const topicState=(topic:Topic)=>topic.subject.merged?"merged":topic.subject.closed?"closed":topic.subject.isDraft?"draft":"open";
export const topicName=(key:TopicKey)=>(key.kind==="issue"?"Issue":"PR")+" #"+key.number;
