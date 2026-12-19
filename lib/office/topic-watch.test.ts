import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {saveOffices} from "./store";
import {registerBossReceiver} from "./boss-bus";
import {arrangement,revise} from "./conversation-list";
import {pullContext} from "./chat-pull";
import {reportChange} from "./topic-watch";
import type {TopicLink} from "./topic-links";
import type {Topic} from "./github-topic";

const status=vi.hoisted(()=>({team:"a".repeat(64),on:true,open:["one"]}));
vi.mock("../routine-delivery",async(original)=>({...await original<typeof import("../routine-delivery")>(),
  withRoutineTurn:async(run:(windows:string[])=>unknown)=>run(status.open)}));
vi.mock("../storage",async(original)=>({...await original<typeof import("../storage")>(),loadSettings:()=>({
  githubTools:status.on,conversationTools:true,workspaceTools:true})}));
vi.mock("./github-tool-links",()=>({canWake:()=>status.team}));
const source={workspace:"D:/one",branch:"fix",head:"a".repeat(40),project:{repo:"team/demo",searchBranch:"fix"}};
const topic={revision:"b".repeat(64),viewer:"reviewer",subject:{number:6,title:"DO_NOT_SHARE",body:"DO_NOT_SHARE",
  headRefName:"fix",headRefOid:source.head,isCrossRepository:false},checks:[{state:"failed"}]} as unknown as Topic;
let off=()=>{};
beforeEach(()=>{localStorage.clear();status.team="a".repeat(64);status.on=true;status.open=["one"];});
afterEach(()=>{off();localStorage.clear();});

function setup(wake=true){
  const office={...buildOffice({template:OFFICE_TEMPLATES[0],name:"確認",workspace:source.workspace,now:1}),id:"one"};
  expect(saveOffices([office])).toBe(true);
  const link:TopicLink={kind:"pull",number:6,repo:source.project.repo,state:"open",head:source.head,context:pullContext(office),
    watch:{wake,team:wake?status.team:"",viewer:"reviewer",revision:"c".repeat(64),branch:"fix",head:source.head,until:Date.now()+900000}};
  const before=revise(arrangement(office),{links:[link],tags:["残す"]})!;
  expect(before).toBeTruthy();
  const notice=vi.fn();
  const messages:string[]=[];
  off=registerBossReceiver((text,target,gate)=>{
    if (!gate || !target) return "notReady";
    const ready=gate(target.id);
    if(ready!=="ready")return ready;
    messages.push(text);
    return "accepted";
  });
  return {office,before,link,messages,notice,fire:(next=topic)=>reportChange(office,before,link,source,next,"ja",notice,()=>true)};
}

it("1回記録してから通知し、本文や操作の提案を要約に混ぜない",async()=>{
  const x=setup();
  await x.fire();
  await x.fire();
  expect(x.messages).toHaveLength(1);
  expect(x.messages[0]).toContain("#6");
  expect(x.messages[0]).not.toContain("DO_NOT_SHARE");
  expect(x.notice).toHaveBeenCalledOnce();
  const kept=arrangement(x.office).value;
  expect(kept.links?.[0].watch).toBeUndefined();
  expect(kept.links?.[0].notice).toBe("reported");
  expect(kept.tags).toEqual(["残す"]);
});

it.each(["off","viewer","team","branch","expired","removed","unchanged","several","notice"])("条件が変わったときや通知だけのときは起動しない %s",async(reason)=>{
  const x=setup(reason!=="notice");
  if(reason==="off")status.on=false;
  if(reason==="viewer")await x.fire({...topic,viewer:"someone-else"});
  else if(reason==="branch")await reportChange(x.office,x.before,x.link,{...source,branch:"other"},topic,"ja",x.notice,()=>true);
  else {
    if(reason==="team")status.team="d".repeat(64);
    if(reason==="expired")x.link.watch!.until=Date.now()-10;
    if(reason==="removed")revise(x.before,{tags:["保持"]});
    if(reason==="several")status.open=["one","one"];
    await x.fire(reason==="unchanged"?{...topic,revision:x.link.watch!.revision}:topic);
  }
  expect(x.messages).toHaveLength(0);
  const kept=arrangement(x.office).value;
  if(reason==="removed")expect(kept.links).toBeUndefined();
  else if(reason==="unchanged")expect(kept.links?.[0].watch).toBeTruthy();
  else expect(kept.links?.[0].watch).toBeUndefined();
});
