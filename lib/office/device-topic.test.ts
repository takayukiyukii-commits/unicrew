import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {askUser} from "../ask-user";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {emptyRun} from "./engine";
import {ownerTarget} from "./owner-view";
import {arrangement,revise} from "./conversation-list";
import {bindTopic,checkTopic,listPeers,ownerContext,ownerStatus,sendTopic,type Grant,type LinkedPC} from "./owner-link";
import {acceptTopic,checkGroup,declineTopic,dismissTopic,maintainTopics,prepareTopic,proposeTopic,sendGroup,topics} from "./device-topic";
import {loadOffices} from "./store";

vi.mock("../ask-user",()=>({askUser:vi.fn()}));
vi.mock("./store",async load=>({...await load<typeof import("./store")>(),loadOffices:vi.fn()}));
vi.mock("./owner-link",()=>({
  bindTopic:vi.fn(()=>()=>{}),onOwnerChange:vi.fn(()=>()=>{}),checkTopic:vi.fn(),pairedHere:()=>true,
  listPeers:vi.fn(),ownerContext:vi.fn(),ownerStatus:vi.fn(),sendTopic:vi.fn(),showTransfer:vi.fn(),
}));
vi.mock("./owner-view",async load=>({...await load<typeof import("./owner-view")>(),ownerAccess:()=>"policy"}));
let off:()=>void;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.useFakeTimers();
  localStorage.clear();
  vi.mocked(askUser).mockResolvedValue(true);
  vi.mocked(checkTopic).mockResolvedValue(true);
  off=maintainTopics();
});
afterEach(()=>{
  vi.advanceTimersByTime(181000);
  off();
  declineTopic();dismissTopic();
  vi.useRealTimers();
});
function setup(){
  const office=buildOffice({name:"ここでだけ見る会話",template:OFFICE_TEMPLATES[0],workspace:"D:/private"});
  office.staff[0].manual="長くても公開しないために個別指示を作成";
  const ctx={office,run:emptyRun(office),available:true,dispatch:vi.fn()};
  const expires=new Date(Date.now()+600000).toISOString();
  const peer:LinkedPC={label:"右のPC",id:crypto.randomUUID(),link:crypto.randomUUID(),expires,state:"active",available:true};
  const grant:Grant={id:peer.link!,name:peer.label,state:"active",access:"transfer",code:"946218",key:"test",expires};
  const profile={host:crypto.randomUUID(),phase:"live" as const,grants:[grant],limits:{remote:"control" as const,askOnly:false,outside:true}};
  const target=ownerTarget(office),share={id:crypto.randomUUID(),access:"policy",target,terminal:false};
  vi.mocked(ownerStatus).mockReturnValue({open:true,profile,share,source:{title:office.name,label:office.name,target,ready:true}});
  vi.mocked(ownerContext).mockReturnValue(ctx);
  vi.mocked(listPeers).mockResolvedValue([peer]);
  vi.mocked(loadOffices).mockReturnValue([office]);
  const receive=vi.mocked(bindTopic).mock.calls[0][0];
  const msg={action:"topic" as const,group:crypto.randomUUID(),receipt:crypto.randomUUID(),name:"見積"};
  const state=()=>receive({action:"topicState",receipt:msg.receipt},ctx,grant);
  return {ctx,profile,office,peer,grant,receive,share,msg,state};
}
it("本人の明示した依頼にだけ番号で答え、受取許可を再確認する。重ねて押しても一度だけ",async()=>{
  const {ctx,office,grant,receive,share,msg,state}=setup();
  expect(await receive(msg,ctx,{...grant,access:"control"})).toEqual({status:"refused"});
  expect(await receive(msg,ctx,grant)).toEqual({status:"pending"});
  expect(await state()).toEqual({status:"pending"});
  expect(arrangement(office).value).toEqual({});
  const req=topics().incoming!;
  await Promise.all([acceptTopic(req),acceptTopic(req)]);
  expect(askUser).toHaveBeenCalledOnce();
  expect(checkTopic).toHaveBeenCalledOnce();
  expect(checkTopic).toHaveBeenCalledWith(grant.id,share.id);
  expect(await state()).toEqual({status:"received"});
  expect(await receive(msg,ctx,grant)).toEqual({status:"received"});
  expect(arrangement(office).value).toEqual({topic:msg.name,group:{id:msg.group,pcs:[grant.name]}});
  expect(topics().incoming).toBeUndefined();
});
it("確認中の失効・会話の変更・断りでは受取側に話題を残さない",async()=>{
  const {ctx,profile,office,grant,receive,msg,state}=setup();
  for(const action of ["decline","revoke","change","timeout","policy","remote"]){
    profile.grants=[grant];
    msg.receipt=crypto.randomUUID();
    expect(await receive(msg,ctx,grant)).toEqual({status:"pending"});
    const incoming=topics().incoming!;
    if(action==="decline")declineTopic();
    else if(action==="timeout")vi.advanceTimersByTime(181000);
    else{
      vi.mocked(checkTopic).mockImplementationOnce(async()=>{
        if(action==="revoke")profile.grants=[];
        if(action==="change")revise(arrangement(office),{tags:["保留"]});
        if(action==="policy")ownerStatus().profile!.limits!.remote="view";
        return action!=="remote";
      });
      await acceptTopic(incoming);
      ownerStatus().profile!.limits!.remote="control";
    }
    expect(await state()).toEqual({status:"refused"});
    expect(arrangement(office).value.topic).toBeUndefined();
  }
});
it("話題と番号だけを送り、結果が不明なら同じ番号で照会してから印を残す",async()=>{
  const {office,peer}=setup();
  expect(prepareTopic(peer,"token")).toBeUndefined();
  expect(prepareTopic(peer,office.staff[0].manual!)).toBeUndefined();
  const plan=prepareTopic(peer,"試験")!;
  expect(proposeTopic(plan)).toBe(true);
  expect(sendTopic).not.toHaveBeenCalled();
  vi.mocked(sendTopic).mockRejectedValueOnce(Error("reply")).mockResolvedValueOnce({status:"pending"}).mockResolvedValueOnce({status:"received"});
  await sendGroup(plan);
  expect(topics().uncertain).toBe(true);
  expect(sendTopic).toHaveBeenCalledOnce();
  expect(sendTopic).toHaveBeenCalledWith(peer.link,{action:"topic",group:plan.group,receipt:plan.receipt,name:"試験"});
  expect(arrangement(office).value).toEqual({});
  await checkGroup(plan);
  expect(arrangement(office).value).toEqual({});
  await checkGroup(plan);
  expect(vi.mocked(sendTopic).mock.calls.slice(1)).toEqual(Array.from({length:2},()=>[peer.link,{action:"topicState",receipt:plan.receipt}]));
  expect(arrangement(office).value).toEqual({topic:"試験",group:{id:plan.group,pcs:[peer.label]}});
  expect(topics().sent).toBeUndefined();
});
it("送信確認を取り消すか、つながっているPCが入れ替わったら何も送らない",async()=>{
  const {office,peer}=setup();
  const plan=prepareTopic(peer,"新規")!;
  vi.mocked(askUser).mockResolvedValueOnce(false);
  await sendGroup(plan);
  vi.mocked(listPeers).mockResolvedValue([{...peer,link:crypto.randomUUID()}]);
  await sendGroup(plan);
  expect(sendTopic).not.toHaveBeenCalled();
  expect(arrangement(office).value).toEqual({});
});
