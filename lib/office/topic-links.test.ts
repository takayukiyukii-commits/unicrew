// @vitest-environment node
import {expect,it} from "vitest";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {allLinks,hereLinks,linkTopic,putLink,validTopicLinks,withoutLink} from "./topic-links";
import {topicKey,type Topic} from "./github-topic";
import {excerpt,selectTopic,topicData} from "./github-tool-data";
import {selectedLinks} from "./github-tool-links";
import {proposedChange} from "./github-tool-write";

const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"テスト",workspace:"D:/one",now:4});
const source={workspace:"D:/one",branch:"fix",head:"a".repeat(40),project:{repo:"team/example",searchBranch:"fix"}};
const topic={subject:{url:"https://github.com/team/example/pull/12",kind:"PullRequest",number:12,
  headRefOid:source.head,headRefName:"fix",isCrossRepository:false,closed:false,merged:false,body:"本文",
  title:"題",comments:{totalCount:0,nodes:[]},labels:{nodes:[]},assignees:{nodes:[]}},checks:[]} as unknown as Topic;
const key={kind:"pull",number:12} as const;

it("リポジトリ・種類・番号が一致するリンクだけを一括で選ぶ",()=>{
  const repo=source.project.repo,url=topic.subject.url;
  expect(topicKey(repo,"pull",url)).toEqual(key);
  expect(topicKey(repo,"issue",url)).toBeUndefined();
  for(const raw of ["12",12.5,0,2147483648,url+"?q=2",url.replace("team","other"),url+"/",url+"/13"]){
    expect(topicKey(repo,"pull",raw)).toBeUndefined();
  }
  expect(selectTopic(repo,"pull",{number:12,url})).toBeUndefined();
  expect(selectedLinks(repo,"pull","link_pull_requests",{urls:[url,url]})).toBeUndefined();
  expect(selectedLinks(repo,"pull","link_pull_requests",{urls:[url,url.replace("12","13")]})).toHaveLength(2);
  expect(selectedLinks(repo,"pull","link_pull_request",{url,wake:true})).toBeUndefined();
});

it("複数のリンクを保ち、別ブランチや別コミットのPRでは会話を完了させない",()=>{
  const first=linkTopic({tags:["メモ"]},office,source,key,topic);
  const second=linkTopic(first,office,source,{...key,number:14},{...topic,subject:{...topic.subject,number:14,headRefName:"other",headRefOid:"b".repeat(40),merged:true}});
  expect(first.pull?.number).toBe(12);
  expect(second.pull).toEqual(first.pull);
  expect(allLinks(office,second,source.project.repo)).toHaveLength(2);
  expect(allLinks(office,second,"other/example")).toHaveLength(0);
  expect(hereLinks({...office,workspace:"D:/moved"},second)).toHaveLength(0);
  const old=allLinks(office,{pull:first.pull},source.project.repo);
  expect(old).toHaveLength(1);
  const removed=withoutLink(second,old[0]);
  expect(removed.pull).toBeUndefined();
  expect(removed.tags).toEqual(["メモ"]);
  expect(removed.links?.map((v)=>v.number)).toEqual([14]);
  const link=old[0];
  expect(validTopicLinks([link,link])).toBe(false);
  expect(validTopicLinks([link])).toBe(true);
  expect(validTopicLinks([{...link,head:"wrong"}])).toBe(false);
  const invalid=putLink(removed,{...link,guide:{head:source.head,text:"a".repeat(4001)}});
  expect(validTopicLinks(invalid.links!)).toBe(false);
});

it("送信前に不明な引数・同時指定・秘密らしい文字を除外する",()=>{
  expect(proposedChange("pull_request_create",{base:"main",title:"A",body:"B"})).toMatchObject({draft:true});
  expect(proposedChange("set_issue_state",{number:22,state:"open"})).toEqual({action:"state",closed:false});
  expect(proposedChange("pull_request_merge",{mode:"queue"})).toEqual({action:"merge",mode:"queue"});
  for(const [name,args] of [
    ["create_issue",{title:"A",body:"B",url:topic.subject.url}],
    ["comment_on_issue",{body:"secret: example"}],["pull_request_update",{title:"T",label:"done",add:true}],
    ["pull_request_merge",{mode:"queue",method:"merge"}],["pull_request_merge",{mode:"now",method:"squash",force:true}],
    ["pull_request_review",{event:"APPROVE",body:"OK"}],["ci_rerun",{run:"1",job:"0"}],
  ] as const) expect(proposedChange(name,args)).toBeUndefined();
  expect(excerpt("secret: example",5,9)).toBe("[withheld]");
  expect(topicData({...topic,subject:{...topic.subject,body:"token: TEST".repeat(200)}},undefined,10).body).toBe("[withheld]");
});
