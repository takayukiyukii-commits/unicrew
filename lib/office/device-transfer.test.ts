import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {t} from "../i18n";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {emptyRun} from "./engine";
import {composeMove} from "./device-move";
import {type OwnerContext,ownerTarget} from "./owner-view";
import {bindHandoff,hideDevices,listPeers,ownerContext,ownerStatus,sendMove,showTransfer,type LinkedPC,type Grant} from "./owner-link";
import {acceptMove,afterReply,checkDelivery,checkReminder,deliver,maintainTransfers,refuseMove,releaseUnknown,transferState} from "./device-transfer";

vi.mock("./owner-link",()=>({
  bindHandoff:vi.fn(()=>()=>{}),hideDevices:vi.fn(),listPeers:vi.fn(),ownerContext:vi.fn(),
  ownerStatus:vi.fn(),sendMove:vi.fn(),showTransfer:vi.fn(),
}));
vi.mock("./owner-view",async load=>({...await load<typeof import("./owner-view")>(),ownerAccess:()=>"local"}));

let unbind:()=>void;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.useFakeTimers();
  unbind=maintainTransfers();
});
afterEach(()=>{
  unbind();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function pair(){
  const office=buildOffice({name:"研究室",template:OFFICE_TEMPLATES[0],workspace:"D:/test"});
  const run=emptyRun(office);
  run.log.push({kind:"boss",staffId:null,id:"request",at:45,text:"次の予定を確認"});
  const host=crypto.randomUUID();
  const offer=(await composeMove(office,run,host,"水曜まで"))!;
  const ctx:OwnerContext={office,run,available:true,dispatch:vi.fn(),move:{
    ready:true,
    accept:vi.fn(async()=>({saved:true})),
    hold:vi.fn(async marker=>{ctx.run={...ctx.run,deviceMove:marker};return true}),
    settle:vi.fn((ticket,received)=>{
      const marker=ctx.run.deviceMove;
      if(!marker||ticket!==marker.receipt)return false;
      ctx.run={...ctx.run,deviceMove:received?{...marker,state:"received"}:undefined};
      return true;
    }),
  }};
  const grant:Grant={id:crypto.randomUUID(),code:"",key:"test",expires:new Date(Date.now()+1800000).toISOString(),
    access:"transfer",state:"active",name:"自宅"};
  const peer:LinkedPC={id:crypto.randomUUID(),link:grant.id,state:"active",available:true,label:"研究室",expires:grant.expires};
  const share={target:ownerTarget(office),access:"local",id:crypto.randomUUID(),terminal:false};
  vi.mocked(ownerStatus).mockReturnValue({open:true,share,profile:{host,phase:"live",grants:[grant]},peers:[peer]});
  vi.mocked(ownerContext).mockReturnValue(ctx);
  vi.mocked(listPeers).mockResolvedValue([peer]);
  const receive=vi.mocked(bindHandoff).mock.calls[0][0];
  const receipt=offer.transfer.receipt;
  const poll={action:"receipt" as const,receipt};
  return {ctx,peer,grant,offer,receive,receipt,poll,share};
}

it("受け取りの確認が戻るまで送信元で二度目を実行できず、確認だけをやり直す",async()=>{
  const {ctx,peer,offer,receipt,poll}=await pair();
  vi.mocked(sendMove).mockResolvedValueOnce({status:"pending"}).mockResolvedValueOnce({status:"received"});
  expect(await deliver(peer,offer,"local")).toBe(true);
  expect(ctx.run.deviceMove?.state).toBe("pending");
  expect(hideDevices).toHaveBeenCalledOnce();
  expect(releaseUnknown(receipt)).toBe(false);
  expect(await deliver(peer,offer,"local")).toBe(false);
  await vi.advanceTimersByTimeAsync(3501);
  expect(ctx.run.deviceMove?.state).toBe("received");
  expect(sendMove).toHaveBeenCalledTimes(2);
  expect(sendMove).toHaveBeenLastCalledWith(peer.link,poll);
  expect(transferState().outgoing).toBeUndefined();
});

it("返事が届かないときは保留し、本人が照合してから解除できる",async()=>{
  const {ctx,peer,offer,receipt}=await pair();
  vi.spyOn(console,"warn").mockImplementation(()=>{});
  vi.mocked(sendMove).mockRejectedValueOnce(new Error("接続終了")).mockResolvedValueOnce({status:"missing"});
  expect(await deliver(peer,offer,"local")).toBe(true);
  expect(transferState().uncertain).toBe(receipt);
  await vi.advanceTimersByTimeAsync(14000);
  expect(sendMove).toHaveBeenCalledOnce();
  expect(ctx.run.deviceMove?.state).toBe("pending");
  await checkDelivery(receipt);
  expect(releaseUnknown(crypto.randomUUID())).toBe(false);
  expect(releaseUnknown(receipt)).toBe(true);
  expect(ctx.run.deviceMove).toBeUndefined();
});

it("確認後の発言追加、接続先の入れ替え、権限の変更では送らない",async()=>{
  const {ctx,peer,offer}=await pair();
  expect(await deliver(peer,offer,"changed")).toBe(false);
  vi.mocked(listPeers).mockResolvedValueOnce([{...peer,label:"別のPC"}]);
  expect(await deliver(peer,offer,"local")).toBe(false);
  ctx.run.log.push({kind:"boss",staffId:null,id:"next",at:47,text:"別件"});
  expect(await deliver(peer,offer,"local")).toBe(false);
  expect(ctx.move?.hold).not.toHaveBeenCalled();
  expect(sendMove).not.toHaveBeenCalled();
});

it("受け取りは専用の許可で一度だけ行い、同じ照会には記録した結果だけを返す",async()=>{
  const {ctx,grant,offer,receive,poll}=await pair();
  expect(await receive(offer.transfer,ctx,{...grant,access:"control"})).toEqual({status:"refused"});
  expect(await receive(poll,ctx,grant)).toEqual({status:"missing"});
  for(let i=0;i<2;i++)expect(await receive(offer.transfer,ctx,grant)).toEqual({status:"pending"});
  expect(showTransfer).toHaveBeenCalledOnce();
  expect(await acceptMove(offer)).toBe(false);
  const pending=transferState().input!.offer;
  expect(await Promise.all([acceptMove(pending),acceptMove(pending)])).toEqual([true,false]);
  for(const msg of [poll,offer.transfer])expect(await receive(msg,ctx,grant)).toEqual({status:"received"});
  expect(ctx.move!.accept).toHaveBeenCalledOnce();
});
it.each(["拒否","期限","権限","切替"])("%sがあれば受信内容を保存しない",async reason=>{
  const {ctx,grant,offer,receive,poll,share}=await pair();
  expect(await receive(offer.transfer,ctx,grant)).toEqual({status:"pending"});
  const current=transferState().input!.offer;
  if(reason==="拒否")refuseMove();
  if(reason==="権限")share.access="updated";
  if(reason==="切替")ctx.office={...ctx.office,id:"other"};
  await vi.advanceTimersByTimeAsync(reason==="期限"?184000:3600);
  expect(await acceptMove(current)).toBe(false);
  expect(await receive(poll,ctx,grant)).toEqual({status:"refused"});
  expect(ctx.move!.accept).not.toHaveBeenCalled();
  // 切れたのは会話の受け取り（3分）。サインインの期限（12時間）の文を出すと、要らないサインインのやり直しになる
  if(reason!=="拒否")expect(transferState().notice).toBe(t("devices.moveExpired"));
  expect(transferState().notice??"").not.toMatch(/サインイン|sign.?in/i);
});
it("完了後の案内は別の依頼になると解除し、自動送信しない",async()=>{
  const {ctx,peer}=await pair();
  ctx.run.busy=true;
  ctx.move!.ready=false;
  afterReply(peer);
  expect(transferState().remind?.peer).toBe(peer.id);
  ctx.run.log.push({kind:"boss",staffId:null,id:"next",at:50,text:"他の仕事"});
  checkReminder();
  expect(transferState().remind).toBeUndefined();
  expect(sendMove).not.toHaveBeenCalled();
});
