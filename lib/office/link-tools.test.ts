// @vitest-environment node
import {beforeEach,expect,it,vi} from "vitest";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {leadOf,emptyRun} from "./engine";
import {ownerTarget} from "./owner-view";
import {invitePeer,listPeers,ownerContext,ownerStatus,removePeer,type LinkedPC} from "./owner-link";
import {proposeDevice} from "./device-transfer";
import {linkAction} from "./link-tools";
import {newScope,type WorkspaceTool} from "./workspace-scope";
import {loadSettings} from "../storage";
import {loadOffices} from "./store";
import type {AppSettings} from "../types";

vi.mock("./store",async load=>({...await load<typeof import("./store")>(),loadOffices:vi.fn()}));
vi.mock("../storage",async load=>({...await load<typeof import("../storage")>(),loadSettings:vi.fn()}));
vi.mock("./device-transfer",()=>({proposeDevice:vi.fn(()=>true)}));
vi.mock("./owner-link",()=>({
  invitePeer:vi.fn(async()=>true),removePeer:vi.fn(async()=>true),listPeers:vi.fn(),ownerContext:vi.fn(),
  ownerStatus:vi.fn(),showTransfer:vi.fn(),
}));
beforeEach(()=>vi.clearAllMocks());
function setup(paired=true){
  const office=buildOffice({name:"資料作成",template:OFFICE_TEMPLATES[0],workspace:"D:/demo"});
  const run=emptyRun(office);
  const staff=leadOf(office)!;
  staff.manual="個別の指示";
  const peer:LinkedPC={id:crypto.randomUUID(),state:paired?"active":null,label:"作業PC",link:paired?crypto.randomUUID():null,
    available:true,expires:paired?new Date(Date.now()+100000).toISOString():null};
  const profile={phase:"paired" as const,grants:[],host:crypto.randomUUID(),code:"456789"};
  vi.mocked(loadOffices).mockReturnValue([office]);
  vi.mocked(ownerStatus).mockReturnValue({open:true,profile,source:{title:office.name,label:office.name,target:ownerTarget(office),ready:true}});
  vi.mocked(ownerContext).mockReturnValue({office,run,dispatch:vi.fn(),available:true});
  vi.mocked(listPeers).mockResolvedValue([peer]);
  const settings={linkTools:true} as AppSettings;
  vi.mocked(loadSettings).mockReturnValue(settings);
  const review=vi.fn<WorkspaceTool["review"]>(async()=>true);
  let active=true;
  const tool:WorkspaceTool={scope:newScope(),call:{kind:"conversation_tool",arguments:{},request_id:"r",session_id:"s",action:"environment_links"},
    office,staff,locale:"ja",getRun:()=>run,review,current:()=>active,save:()=>false,settings:()=>settings};
  const ask=(action="environment_links",args:Record<string,unknown>={})=>
    linkAction({...tool,call:{...tool.call,action,arguments:args}},[office]);
  async function handle(){
    const [ok,answer]=await ask();
    expect(ok).toBe(true);
    const data=JSON.parse(answer).devices[0];
    expect(data.name).toBe(peer.label);
    expect(data.environmentId).toMatch(/^pc-/);
    for(const hidden of [profile.host,profile.code,office.workspace,staff.manual,peer.id,peer.link])if(hidden)expect(answer).not.toContain(hidden);
    return data.environmentId;
  }
  return {office,ask,handle,tool,peer,profile,review,settings,leave:()=>{active=false}};
}

it("閲覧許可と接続依頼を別に聞き、同じ依頼では再実行しない",async()=>{
  const {handle,ask,peer,review}=setup(false);
  const environmentId=await handle();
  expect((await ask("environment_link",{environmentId}))[0]).toBe(true);
  expect(invitePeer).toHaveBeenCalledWith(peer);
  expect((await ask("environment_link",{environmentId}))[0]).toBe(false);
  expect(invitePeer).toHaveBeenCalledOnce();
  expect(review.mock.calls.map(row=>row[0])).toEqual(["share","change"]);
});
it("解除するのは本人が選んだ接続だけ",async()=>{
  const {handle,ask,peer}=setup();
  expect((await ask("environment_unlink",{environmentId:peer.id}))[0]).toBe(false);
  const environmentId=await handle();
  expect((await ask("environment_unlink",{environmentId}))[0]).toBe(true);
  expect(removePeer).toHaveBeenCalledWith(peer);
});
it("引き継ぎは候補を提示するところまでで、本文の送信を引数で指示できない",async()=>{
  const {handle,ask,office,peer}=setup();
  const environmentId=await handle();
  expect((await ask("thread_handoff",{environmentId,history:"内容"}))[0]).toBe(false);
  expect(proposeDevice).not.toHaveBeenCalled();
  expect((await ask("thread_handoff",{environmentId}))[0]).toBe(true);
  expect(proposeDevice).toHaveBeenCalledWith(office.id,peer.id);
  expect(invitePeer).not.toHaveBeenCalled();
});
it.each(["拒否","接続先","アカウント","設定","依頼"])("確認中に%sが変わった場合の制御",async reason=>{
  const {handle,ask,review,peer,profile,settings,leave}=setup();
  const environmentId=await handle();
  review.mockImplementationOnce(async()=>{
    if(reason==="接続先")vi.mocked(listPeers).mockResolvedValue([{...peer,link:crypto.randomUUID()}]);
    if(reason==="アカウント")profile.host=crypto.randomUUID();
    if(reason==="設定")settings.linkTools=false;
    if(reason==="依頼")leave();
    return reason!=="拒否";
  });
  expect((await ask("environment_unlink",{environmentId}))[0]).toBe(false);
  expect(removePeer).not.toHaveBeenCalled();
});
it("表示を断ると、呼び出し側に接続先の一覧も内部の番号も残らない",async()=>{
  const {review,ask,peer,tool}=setup();
  review.mockResolvedValue(false);
  const [ok,answer]=await ask();
  expect(ok).toBe(false);
  expect(answer).not.toContain(peer.label);
  expect(tool.scope.links).toBeUndefined();
});
