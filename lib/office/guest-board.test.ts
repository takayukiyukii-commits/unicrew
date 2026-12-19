import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {askUser} from "../ask-user";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {emptyRun} from "./engine";
import {ownerTarget} from "./owner-view";
import {bindBoard,checkGuest,guestCancel,guestOpen,ownerContext,ownerStatus,type Grant} from "./owner-link";
import {boardState,cancelGuest,declineComment,inviteGuest,latestReport,maintainBoard,publishBoard} from "./guest-board";

vi.mock("../ask-user",()=>({askUser:vi.fn()}));
vi.mock("./owner-link",()=>({
  bindBoard:vi.fn(()=>()=>{}),onOwnerChange:vi.fn(()=>()=>{}),checkGuest:vi.fn(),guestOpen:vi.fn(),
  guestCancel:vi.fn(),ownerContext:vi.fn(),ownerStatus:vi.fn(),showTransfer:vi.fn(),
}));
vi.mock("./owner-view",async load=>({...await load<typeof import("./owner-view")>(),ownerAccess:()=>"permitted"}));
let off:()=>void;
beforeEach(()=>{
  vi.clearAllMocks();vi.useFakeTimers();localStorage.clear();
  vi.mocked(askUser).mockResolvedValue(true);
  vi.mocked(checkGuest).mockResolvedValue(true);
  off=maintainBoard();
});
afterEach(()=>{
  vi.mocked(ownerStatus).mockReturnValue({open:false});
  vi.advanceTimersByTime(5000);
  off();vi.useRealTimers();
});
function fixture(){
  const office=buildOffice({name:"共有しない件名",template:OFFICE_TEMPLATES[0],workspace:"D:/private"});
  office.staff[0].manual="責任者のためだけの長い個別指示を書いておく";
  const run=emptyRun(office);
  run.log.push({kind:"lead",id:"test",staffId:null,text:"確認したら渡せる報告",at:12});
  run.log.push({kind:"boss",id:"2",staffId:null,text:"内輪の質問",at:13});
  const ctx={office,run,available:true,dispatch:vi.fn()};
  const grant:Grant={name:"先方",access:"guest",state:"active",id:crypto.randomUUID(),key:"public",
    code:"453999",expires:new Date(Date.now()+800000).toISOString()};
  const profile={host:crypto.randomUUID(),phase:"live" as const,grants:[grant],limits:{remote:"control" as const,askOnly:false,outside:true}};
  const scope=crypto.randomUUID();
  const share={id:scope,access:"permitted",target:ownerTarget(office),terminal:true};
  vi.mocked(ownerStatus).mockReturnValue({open:true,profile,share});
  vi.mocked(ownerContext).mockReturnValue(ctx);
  const receive=vi.mocked(bindBoard).mock.calls[0][0];
  const read=()=>receive({action:"board"},grant,scope);
  const offer={action:"comment" as const,text:"こちらの感想です",receipt:crypto.randomUUID()};
  return {ctx,profile,grant,receive,read,offer,scope};
}
it("招待前にPC側で確認を求め、番号をリンクに入れずに取消と失効を扱う",async()=>{
  const {profile}=fixture();
  profile.grants=[];
  const answer={code:"00826633",expires:new Date(Date.now()+120000).toISOString()};
  vi.mocked(guestOpen).mockResolvedValue(answer);
  vi.mocked(guestCancel).mockResolvedValue(true);
  vi.mocked(askUser).mockResolvedValueOnce(false);
  await inviteGuest();
  expect(guestOpen).not.toHaveBeenCalled();
  await inviteGuest();
  expect(boardState().invitation?.url).not.toContain(answer.code);
  expect(boardState().invitation?.url).toContain(profile.host);
  await cancelGuest();
  expect(guestCancel).toHaveBeenCalledOnce();
  expect(boardState().invitation).toBeUndefined();
  await inviteGuest();
  vi.advanceTimersByTime(122000);
  expect(boardState().invitation).toBeUndefined();
  profile.limits.outside=false;
  await inviteGuest();
  expect(guestOpen).toHaveBeenCalledTimes(2);
});
it("個別指示を引用した行は、手順が変わった後も招待客用の報告に選ばない",()=>{
  const {ctx}=fixture();
  ctx.run.log[0].privateQuote=true;
  expect(latestReport()).toBeUndefined();
});

it("相手が読めるのはPC側で許可した文だけ。会話に書かずAIを動かさず保存もしない",async()=>{
  const {ctx,grant,scope,offer,receive,read}=fixture();
  const before=JSON.stringify(ctx.run);
  expect(latestReport()).toBe("確認したら渡せる報告");
  expect(read()).toMatchObject({lines:[]});
  expect(await publishBoard(grant,"token: 個人用")).toBe(false);
  expect(await publishBoard(grant,ctx.office.staff[0].manual!)).toBe(false);
  expect(askUser).not.toHaveBeenCalled();
  expect(await publishBoard(grant,"選んだ報告")).toBe(true);
  expect(receive(offer,grant,scope)).toEqual({ok:true});
  expect(JSON.stringify(read())).not.toContain(offer.text);
  expect(await publishBoard(grant,"書き換え",offer.receipt)).toBe(false);
  expect(await publishBoard(grant,offer.text,offer.receipt)).toBe(true);
  expect(read()).toMatchObject({lines:[{role:"host",text:"選んだ報告"},{role:"guest",id:offer.receipt,text:offer.text}]});
  expect(receive(offer,grant,scope)).toEqual({ok:true,duplicate:true});
  expect(checkGuest).toHaveBeenCalledTimes(2);
  expect(ctx.dispatch).not.toHaveBeenCalled();
  expect(JSON.stringify(ctx.run)).toBe(before);
  expect(JSON.stringify(localStorage)).not.toContain(offer.text);
});
it("断った文、時間切れ、承認中の失効・接続変更を反映しない",async()=>{
  const {grant,scope,offer,profile,receive,read}=fixture();
  expect(receive(offer,{...grant,access:"view"},scope)).toEqual({ok:false});
  expect(receive(offer,grant,crypto.randomUUID())).toEqual({ok:false});
  expect(receive(offer,grant,scope)).toEqual({ok:true});
  expect(receive({...offer,receipt:crypto.randomUUID()},grant,scope)).toEqual({ok:false});
  declineComment(offer.receipt);
  expect(read()).toMatchObject({declined:offer.receipt,lines:[]});
  offer.receipt=crypto.randomUUID();
  expect(receive(offer,grant,scope)).toEqual({ok:true});
  vi.advanceTimersByTime(92000);
  expect(read()).toMatchObject({declined:offer.receipt,lines:[]});
  vi.mocked(checkGuest).mockResolvedValueOnce(false);
  expect(await publishBoard(grant,"許可を取り消した")).toBe(false);
  expect(read()).toMatchObject({lines:[]});
  vi.mocked(checkGuest).mockImplementationOnce(async()=>{profile.grants=[];return true});
  expect(await publishBoard(grant,"停止済み")).toBe(false);
  expect(read()).toEqual({ok:false});
  expect(boardState().board).toBeUndefined();
});
it("相手には個別指示との一致を知らせず、本人が誤って承認しても表示しない",async()=>{
  const {ctx,grant,scope,offer,receive,read}=fixture();
  const text=ctx.office.staff[0].manual!;
  expect(receive({...offer,text},grant,scope)).toEqual({ok:true});
  expect(JSON.stringify(read())).not.toContain(text);
  expect(await publishBoard(grant,text,offer.receipt)).toBe(false);
  expect(checkGuest).not.toHaveBeenCalled();
  expect(JSON.stringify(read())).not.toContain(text);
});
