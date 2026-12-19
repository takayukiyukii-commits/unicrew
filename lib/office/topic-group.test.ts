import {expect,it} from "vitest";
import {arrangement,joinTopic,revise} from "./conversation-list";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {changeTopic,linkTopicHere,topicIdentity,uniqueTopic,validGroup} from "./topic-group";

it("同名の別の話題を区別し、名前を変えても選んだ番号を保持する",()=>{
  const a={topic:"Ａ",group:{id:crypto.randomUUID(),pcs:["机"]}};
  const b={topic:"a",group:{id:crypto.randomUUID()}};
  expect(topicIdentity(a)).not.toBe(topicIdentity(b));
  expect(topicIdentity(changeTopic(a,"企画",a.group))).toBe(topicIdentity(a));
  expect(uniqueTopic([a,b],"A")).toBeNull();
  expect(uniqueTopic([a,a],"A")).toEqual({id:a.group.id});
  expect(uniqueTopic([{topic:"A"},b],"A")).toBeNull();
  expect(uniqueTopic([{topic:"旧"}],"旧")).toBeUndefined();
  expect(changeTopic({...a,tags:["予定"]})).toEqual({tags:["予定"]});
});
it("同じ話題に限ってPC名を重ねず、ほかの会話の情報はコピーしない",()=>{
  const id=crypto.randomUUID();
  const a=linkTopicHere({unread:true},"話題",id,"机")!;
  expect(linkTopicHere(a,"話題",id,"机")).toEqual(a);
  expect(linkTopicHere(a,"話題",id,"作業場")).toMatchObject({unread:true,group:{id,pcs:["机","作業場"]}});
  expect(linkTopicHere(a,"別",id,"作業場")).toBeUndefined();
  expect(linkTopicHere(a,"話題",crypto.randomUUID(),"作業場")).toBeUndefined();
  for(const pcs of [["机","机"],[""],["改行\n名"],["a".repeat(41)],Array.from({length:9},(_,i)=>String(i))]){
    expect(validGroup({id,pcs})).toBe(false);
  }
  const office=buildOffice({name:"同じ話題",template:OFFICE_TEMPLATES[0],workspace:"D:/demo"});
  const other={...office,id:"other"},next={...office,id:"next"};
  expect(revise(arrangement(office),a)).toBeTruthy();
  expect(revise(arrangement(other),{topic:"話題"})).toBeTruthy();
  expect(joinTopic(next,"話題",[office,other])).toBe(false);
  expect(joinTopic(next,"話題",[office,other],arrangement(office).value)).toBe(true);
  expect(arrangement(next).value).toEqual({topic:"話題",group:{id}});
});
