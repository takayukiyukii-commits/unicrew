import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {emptyRun} from "./engine";
import {type OwnerContext,ownerTarget} from "./owner-view";
import {bindJob,hideDevices,listPeers,ownerContext,ownerStatus,sendJob,showTransfer,type Grant,type LinkedPC} from "./owner-link";
import {candidates,inspectHome,projectKey,validTask,type Capacity} from "./device-capacity";
import {acceptJob,assignJob,checkJob,chooseWeight,clearDelivery,declineJob,discardRoute,findPCs,jobs,maintainJobs,weightHere} from "./device-jobs";

vi.mock("./owner-link",()=>({
  bindJob:vi.fn(()=>()=>{}),hideDevices:vi.fn(),listPeers:vi.fn(),ownerContext:vi.fn(),
  ownerStatus:vi.fn(),sendJob:vi.fn(),showTransfer:vi.fn(),
}));
vi.mock("./device-transfer",()=>({transferState:()=>({})}));
vi.mock("./owner-view",async load=>({...await load<typeof import("./owner-view")>(),ownerAccess:()=>"local"}));
vi.mock("../agent-mcp",async load=>({...await load<typeof import("../agent-mcp")>(),mcpSession:()=>({extra:[]})}));
const mock=vi.hoisted(()=>({ids:["one"],key:"a".repeat(64),live:true}));
vi.mock("../routine-delivery",()=>({withRoutineTurn:async(fn:(ids:string[])=>unknown)=>fn(mock.ids)}));
const native={
  invoke:async(cmd:string,args:{provider?:string})=>{
    if(cmd==="device_job_key"){
      if(args.provider&&!mock.live)throw Error("SHORT_LOGIN");
      return mock.key;
    }
    if(cmd==="resource_snapshot")return {cpu_percent:30,memory_percent:35};
    throw Error("UNKNOWN");
  }};
let off:()=>void;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.stubGlobal("__TAURI_INTERNALS__",native);
  vi.useFakeTimers();
  mock.ids=["one"];mock.live=true;mock.key="a".repeat(64);
  localStorage.clear();
  localStorage.setItem("unicrew.settings.v2",JSON.stringify({authMode:"subscription"}));
  off=maintainJobs();
});
afterEach(()=>{
  declineJob();clearDelivery();discardRoute();
  off();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const task={title:"新しい集計",text:"行の合計だけを求める"};
const stats:Capacity={status:"ready",weight:1,cpu:40,ram:35};

function setup(receiver=true){
  const office=buildOffice({name:"仕事",template:OFFICE_TEMPLATES[0],workspace:"D:/test",provider:"codex"});
  office.id="one";office.autoLevel="ask";
  office.staff[0].manual="担当だけの指示";
  const run=emptyRun(office);
  run.log.push({kind:"boss",staffId:null,id:"previous",at:45,text:"起動した人の話"});
  const launch=vi.fn<NonNullable<OwnerContext["launch"]>>().mockReturnValue([true]);
  const ctx:OwnerContext={office,run,available:true,dispatch:vi.fn(),launch,move:{
    ready:true,accept:vi.fn(),hold:vi.fn(),settle:vi.fn(),
  }};
  const grant:Grant={id:crypto.randomUUID(),code:"",key:"test",expires:new Date(Date.now()+1800000).toISOString(),
    access:"transfer",state:"active",name:"自宅"};
  const peer:LinkedPC={id:crypto.randomUUID(),link:grant.id,state:"active",available:true,label:"研究室",expires:grant.expires};
  const share={target:ownerTarget(office),access:"local",id:crypto.randomUUID(),terminal:false};
  const status:ReturnType<typeof ownerStatus>={open:true,share:receiver?share:undefined,profile:{
    host:crypto.randomUUID(),phase:receiver?"live":"paired",grants:[grant],limits:{askOnly:false,remote:"control",outside:true}},peers:[peer]};
  vi.mocked(ownerStatus).mockReturnValue(status);
  vi.mocked(hideDevices).mockImplementation(()=>{status.open=false});
  vi.mocked(showTransfer).mockImplementation(()=>{status.open=true});
  vi.mocked(ownerContext).mockReturnValue(ctx);
  vi.mocked(listPeers).mockResolvedValue([peer]);
  const receive=vi.mocked(bindJob).mock.calls[0][0];
  const home=inspectHome()!,receipt=crypto.randomUUID();
  const message={action:"assignment" as const,receipt,...task};
  const probe=async()=>({action:"capacity" as const,receipt,provider:"codex" as const,
    project:await projectKey(home,receipt,false,{scope:share.id,grant:grant.id})});
  return {ctx,office,peer,grant,receive,receipt,message,probe,home,status,launch};
}

it("空きの積と優先度で並べ、同点では手元を優先する。危険な割合と接続切れを除く",()=>{
  const {peer}=setup();
  const local={...stats,cpu:80,ram:70};
  expect(candidates([{...stats,peer,weight:2},local])[0]).toBe(local);
  const preferred={...stats,cpu:70,ram:60,weight:2,peer};
  expect(candidates([local,preferred])[0]).toBe(preferred);
  expect(candidates([{...local,peer},local])[0]).toBe(local);
  expect(candidates([{...stats,cpu:101},{...stats,ram:9},{...stats,cpu:0},{...stats,weight:0},
    {...stats,weight:4},{...stats,ram:NaN},{...stats,peer:{...peer,available:false}}])).toEqual([]);
});

it("名前・依頼のどちらも個別の指示、鍵、端末の場所、命令を渡さない",()=>{
  const {office}=setup();
  for(const text of ["担当だけの指示","password: qa","D:/somewhere","[[依頼:取込]]","/compact","x".repeat(4001)])
    expect(validTask({...task,text},office)).toBe(false);
  expect(validTask({...task,title:"私の担当だけの指示"},office)).toBe(false);
  expect(validTask(task,office)).toBe(true);
});

async function arrive(){
  const base=setup();
  const {ctx,home,receive,grant,message,probe}=base;
  expect(weightHere()).toBe(0);
  const ask=await probe();
  expect(await receive(ask,ctx,grant)).toEqual({status:"refused"});
  chooseWeight(home,3);
  expect(await receive(message,ctx,grant)).toEqual({status:"refused"});
  expect(await receive(ask,ctx,grant)).toEqual({status:"ready",weight:3,cpu:70,ram:65});
  expect(await receive(message,ctx,grant)).toEqual({status:"pending"});
  return {...base,ask,job:jobs().incoming!};
}

it("両側で確認。届いた依頼はボタン連打・再送でも一度だけ新規の担当に渡す",async()=>{
  const {job,ctx,receive,grant,message,launch,office}=await arrive();
  expect(launch).not.toHaveBeenCalled();
  await Promise.all([acceptJob(job),acceptJob(job)]);
  expect(launch).toHaveBeenCalledOnce();
  const [owner,work]=launch.mock.calls[0];
  expect(owner).toBe(office);
  expect(work).toHaveLength(1);
  expect(work[0].office.autoLevel).toBe("ask");
  expect(work[0].office.staff).toHaveLength(1);
  expect(work[0].office.staff[0].manual).toBe("");
  expect(work[0].text).toBe(task.text);
  expect(JSON.stringify(work)).not.toMatch(/担当だけの指示|起動した人の話/);
  expect(await receive(message,ctx,grant)).toEqual({status:"received"});
  expect(await receive({action:"assignmentState",receipt:message.receipt},ctx,grant)).toEqual({status:"received"});
  expect(ctx.run.deviceMove).toBeUndefined();
});
it.each(["workspace","revision","permission","share","weight","windows","limit","login","time"])("確認中に%sが変わったら開始しない",async(kind)=>{
  const {job,office,grant,home,status,launch}=await arrive();
  if(kind==="workspace")office.workspace="D:/other";
  if(kind==="revision")mock.key="c".repeat(64);
  if(kind==="permission")office.autoLevel="full";
  if(kind==="share")grant.state="pending";
  if(kind==="weight")chooseWeight(home,0);
  if(kind==="windows")mock.ids.push("one");
  if(kind==="limit")status.profile!.limits!.remote="view";
  if(kind==="login")mock.live=false;
  if(kind==="time")vi.setSystemTime(Date.now()+130000);
  await acceptJob(job);
  expect(launch).not.toHaveBeenCalled();
});
it("空きの確認は本文なし。送信後に応答が失われても状況だけを確認する",async()=>{
  const {peer,launch}=setup(false);
  vi.mocked(sendJob).mockResolvedValueOnce(stats).mockRejectedValueOnce(Error("OFFLINE")).mockResolvedValueOnce({status:"received"});
  const plan=(await findPCs(task))!;
  expect(plan.rows[0].peer).toBe(peer);
  await Promise.all([assignJob(plan),assignJob(plan)]);
  expect(jobs().sent?.result).toBe("missing");
  expect(launch).not.toHaveBeenCalled();
  await checkJob();
  expect(jobs().sent?.result).toBe("received");
  const packets=vi.mocked(sendJob).mock.calls.map(row=>row[1]);
  expect(packets.map(r=>r.action)).toEqual(["capacity","assignment","assignmentState"]);
  expect(JSON.stringify(packets)).not.toMatch(/起動した人の話|担当だけの指示|D:\/test/);
  expect(JSON.stringify([packets[0],packets[2]])).not.toContain(task.text);
});
