// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { canMergeNow, defaults, mergeChoice, mergeOptions, mergeTarget, rememberMerge } from "./github-merge";
import { proposedChange } from "./github-tool-write";
import type { Topic, TopicSource } from "./github-topic";
import type { ReviewPage } from "./github-review";

const source:TopicSource={workspace:"/qa",branch:"topic",head:"a".repeat(40),project:{repo:"org/demo",searchBranch:"topic"}};
const target={number:12,head:source.head,after:null};
const empty={totalCount:0,nodes:[]};
const fields={id:"PR12",number:12,url:"https://github.com/ORG/demo/pull/12",title:"日本語",updatedAt:"2026-10-01",closed:false,
  viewerCanUpdate:true,isDraft:false,author:null,labels:empty,assignees:empty};
const page:ReviewPage={target,history:[],data:{changesAvailable:true,revision:"d".repeat(64),viewer:"tester",
  subject:{...fields,kind:"PullRequest",head:source.head,branch:"topic",fork:false,threads:null,reactions:[],requests:null}}};
const topic:Topic={changesAvailable:true,revision:"e".repeat(64),viewer:"tester",
  subject:{...fields,kind:"PullRequest",body:"OK",comments:empty,reviews:null,merged:false,mergedAt:null,isCrossRepository:false,
    baseRefName:"main",headRefName:"topic",baseRefOid:"b".repeat(40),headRefOid:source.head,mergeable:"MERGEABLE",
    reviewDecision:"APPROVED",autoMergeRequest:null,mergeQueueEntry:null},
  checks:[{name:"unit",state:"passed",job:null}],totalChecks:1,rollup:"SUCCESS"};
const options={method:"squash" as const,removeAgentCredits:true};

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
describe("GitHubでの取り込み",()=>{
  it("表示した人と対象が同じで、まだ取り込み待ちでない場合だけ進む",()=>{
    expect(mergeTarget(source,page,topic)).toBe(true);
    for(const patch of [{viewer:"other"},{changesAvailable:false}]){
      expect(mergeTarget(source,page,{...topic,...patch})).toBe(false);
    }
    for(const patch of [{id:"PR13"},{url:"https://github.com/org/demo/pull/13"},{number:13},{kind:"Issue" as const},
      {headRefName:"other"},{headRefOid:"b".repeat(40)},{baseRefName:null},{baseRefOid:"abc"},{updatedAt:"2026-11-01"},
      {closed:true},{merged:true},{isDraft:true},{isCrossRepository:true},{mergeQueueEntry:{id:"x"}},{autoMergeRequest:{enabledAt:"y"}}]){
      expect(mergeTarget(source,page,{...topic,subject:{...topic.subject,...patch}})).toBe(false);
    }
    expect(mergeTarget({...source,project:{...source.project,repo:"else/demo"}},page,topic)).toBe(false);
  });
  it("競合・要レビュー・失敗・読み残しを今すぐ取り込まない",()=>{
    expect(canMergeNow(topic)).toBe(true);
    expect(canMergeNow({...topic,totalChecks:2})).toBe(false);
    expect(canMergeNow({...topic,rollup:"PENDING"})).toBe(false);
    expect(canMergeNow({...topic,checks:[{name:"unit",state:"failed",job:null}]})).toBe(false);
    for(const patch of [{reviewDecision:"REVIEW_REQUIRED"},{reviewDecision:"CHANGES_REQUESTED"},{mergeable:"CONFLICTING"},{mergeable:null}]){
      expect(canMergeNow({...topic,subject:{...topic.subject,...patch}})).toBe(false);
    }
  });
  it("除外をAIから指定できず、リベースと待ち列には付けない",()=>{
    expect(proposedChange("pull_request_merge",{mode:"now",method:"merge",number:12,removeAgentCredits:true})).toBeUndefined();
    expect(mergeChoice("queue",options)).toEqual({action:"merge",mode:"queue"});
    expect(mergeChoice("auto",{...options,method:"rebase"})).toEqual({action:"merge",mode:"auto",method:"rebase"});
    expect(mergeChoice("now",options)).toEqual({action:"merge",mode:"now",method:"squash",removeAgentCredits:true});
    expect(mergeChoice("now",defaults)).toEqual({action:"merge",mode:"now",method:"merge"});
  });
  it("アカウントとリポジトリごとの選択だけ覚え、待ち列は上書きしない",()=>{
    const data=new Map<string,string>();
    vi.stubGlobal("window",{localStorage:{getItem:(k:string)=>data.get(k),setItem:(k:string,v:string)=>data.set(k,v)}});
    expect(mergeOptions("org/demo","tester")).toEqual(defaults);
    expect(rememberMerge("Org/Demo","Tester",mergeChoice("auto",options))).toBe(true);
    expect(rememberMerge("org/demo","tester",mergeChoice("queue",options))).toBe(true);
    expect(data.size).toBe(1);
    const key=Array.from(data.keys())[0];
    expect(key).toMatch(/^unicrew\.merge\.v1\.[a-f0-9]{64}$/);
    expect(JSON.parse(data.get(key)!)).toEqual(options);
    expect(mergeOptions("org/demo","tester")).toEqual(options);
    expect(mergeOptions("org/demo","other")).toEqual(defaults);
    expect(mergeOptions("org/other","tester")).toEqual(defaults);
    data.set(key,JSON.stringify({method:"merge",removeAgentCredits:"true"}));
    expect(mergeOptions("org/demo","tester")).toEqual(defaults);
    vi.spyOn(console,"warn").mockImplementation(()=>{});
    vi.stubGlobal("window",{get localStorage(){throw Error("blocked");}});
    expect(mergeOptions("org/demo","tester")).toEqual(defaults);
    expect(rememberMerge("org/demo","tester",mergeChoice("now",options))).toBe(false);
  });
});
