import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { sameReview, type ReviewPage } from "./github-review";
import type { Topic, TopicChange, TopicSource } from "./github-topic";

export type MergeMethod = "merge" | "squash" | "rebase";
export type MergeMode = "now" | "auto" | "queue";
export type MergeOptions = {method:MergeMethod; removeAgentCredits:boolean};
export type MergeChoice = Extract<TopicChange,{action:"merge"}>;
export const mergeMethods: MergeMethod[]=["merge","squash","rebase"];
export const defaults: MergeOptions={method:"merge",removeAgentCredits:false};

// 保存するのは前回の選択だけ。PR番号、本文、利用者名は保存せず、対象ごとに分ける。
function key(repo:string,viewer:string) {
  return "unicrew.merge.v1."+bytesToHex(sha256(utf8ToBytes(JSON.stringify([repo.toLowerCase(),viewer.toLowerCase()]))));
}
export function mergeOptions(repo:string,viewer:string):MergeOptions{
  try{
    const saved=window.localStorage.getItem(key(repo,viewer));
    const options=saved && saved.length<160 ? JSON.parse(saved) : null;
    if(options && mergeMethods.includes(options.method) && typeof options.removeAgentCredits==="boolean")
      return {method:options.method,removeAgentCredits:options.removeAgentCredits};
  }catch(error){console.warn("前回の取り込み方法を読めませんでした",error instanceof Error?error.name:"storage");}
  return {...defaults};
}

export function rememberMerge(repo:string,viewer:string,choice:MergeChoice) {
  if (!choice.method || choice.mode==="queue") return true;
  const {method}=choice;
  const removeAgentCredits=method!=="rebase" && choice.removeAgentCredits===true;
  try{
    window.localStorage.setItem(key(repo,viewer),JSON.stringify({method,removeAgentCredits}));
    return true;
  }catch(error){
    console.warn("取り込み方法を保存できませんでした",error instanceof Error?error.name:"storage");
    return false;
  }
}

export function mergeTarget(source:TopicSource,page:ReviewPage,topic:Topic){
  const a=page.data.subject, b=topic.subject;
  return !!a.head && !a.closed && a.isDraft===false && a.fork===false &&
    page.data.changesAvailable && topic.changesAvailable && sameReview(page.data,source.project,page.target) &&
    topic.viewer===page.data.viewer && b.id===a.id && b.url.toLowerCase()===a.url.toLowerCase() && b.number===a.number &&
    b.headRefOid===a.head && !!b.headRefName && b.headRefName===a.branch && b.kind==="PullRequest" &&
    b.updatedAt===a.updatedAt && !b.closed && b.merged===false && b.isDraft===false && b.isCrossRepository===false &&
    !b.mergeQueueEntry && !b.autoMergeRequest && !!b.baseRefName && !!b.baseRefOid &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(b.baseRefOid);
}

export function canMergeNow(topic:Topic){
  const s=topic.subject;
  return s.mergeable==="MERGEABLE" && s.reviewDecision!=="CHANGES_REQUESTED" && s.reviewDecision!=="REVIEW_REQUIRED" &&
    (topic.rollup===null||topic.rollup==="SUCCESS") && topic.totalChecks===topic.checks.length &&
    topic.checks.every(row=>row.state==="passed" || row.state==="skipped");
}

export function mergeChoice(mode:MergeMode,options:MergeOptions): MergeChoice {
  if(mode==="queue") return {action:"merge",mode};
  return {action:"merge",mode,method:options.method,...(options.removeAgentCredits && options.method!=="rebase" && {removeAgentCredits:true})};
}
