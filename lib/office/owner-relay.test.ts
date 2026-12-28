import { expect,it,vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { ownerTarget } from "./owner-view";
import { bindOwner,disconnect,ownerStatus,startSharing,refreshOwner,relayClock } from "./owner-link";

it("隠した窓は1秒の合図で動き、2秒途絶えたときだけ予備で1回進む",()=>{
  vi.useFakeTimers({toFake:["performance","setTimeout","clearTimeout","setInterval","clearInterval"]});
  try{
    const step=vi.fn();
    const clock=relayClock(step);
    for(let i=0;i<361;i++){
      vi.advanceTimersByTime(1000);
      clock.pulse();
      clock.backup();
    }
    expect(step).toHaveBeenCalledTimes(361);
    vi.advanceTimersByTime(1000);
    clock.backup();
    expect(step).toHaveBeenCalledTimes(361);
    vi.advanceTimersByTime(1000);
    clock.backup();
    clock.pulse();
    expect(step).toHaveBeenCalledTimes(362);
  }finally{vi.useRealTimers()}
});

const fake=vi.hoisted(()=>({invoke:vi.fn(), events:new Map<string,(e:{payload:unknown})=>void>()}));
vi.mock("../tauri",()=>({isTauri:()=>true}));
vi.mock("@tauri-apps/api/core",()=>({invoke:fake.invoke}));
vi.mock("@tauri-apps/api/event",()=>({listen:async(name:string,cb:(e:{payload:unknown})=>void)=>{
  fake.events.set(name,cb);
  return ()=>fake.events.delete(name);
}}));

it("共有中は画面から確認を重ねず、再接続・権限変更と切り替えを反映する",async()=>{
  const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"PC",workspace:"D:/sample",now:20});
  localStorage.setItem("unicrew.settings.v2",JSON.stringify({authMode:"subscription"}));
  const run=emptyRun(office);
  const off=bindOwner(()=>({office,run,available:true,dispatch:()=>true}));
  const profile={phase:"paired",host:"pc",kept:true,grants:[],limits:{remote:"control",outside:true,askOnly:false}};
  const actions:string[]=[];
  let revision=1, connected=true, issue:string|undefined;
  fake.invoke.mockImplementation(async(cmd,args)=>{
    if(cmd==="owner_link"){
      const op=args.request.action;
      actions.push(op);
      if(op==="poll")return profile;
      if(op==="share"){expect(args.request.direct).toBeUndefined(); expect(args.request.tail).toBeUndefined()}
      return true;
    }
    if(cmd==="remote_relay_status")return {active:true,scope:args.scope,revision,connected,issue};
    return true;
  });
  const pulse=()=>fake.events.get("remote-relay://pulse")?.({payload:ownerStatus().share?.id});
  try{
    await refreshOwner(true);
    expect(await startSharing(ownerTarget(office),false)).toBe(true);
    await vi.waitFor(()=>expect(ownerStatus().relayReady).toBe(true));
    expect(fake.events.size).toBe(5);
    for(let i=0;i<30;i++)await refreshOwner(true);
    expect(actions).toEqual(["poll","share"]);
    // 作り物の時計は 0 から始まる。起動に時間がかかった回でも、直前の確認より後の時刻になるまで進める
    const before=performance.now();
    vi.useFakeTimers({toFake:["performance"]});
    // 受付が止まったら、いまの線が切れる前でも「使えます」とは出さない
    issue="disabled";
    vi.advanceTimersByTime(before+10000);pulse();
    await vi.waitFor(()=>expect(ownerStatus().relayClosed).toBe(true));
    expect(ownerStatus().relayReady).toBe(false);
    issue=undefined;
    vi.advanceTimersByTime(1000);pulse();
    await vi.waitFor(()=>expect(ownerStatus().relayReady).toBe(true));
    connected=false;
    vi.advanceTimersByTime(1000);pulse();
    await vi.waitFor(()=>expect(ownerStatus().retrying).toBe(true));
    expect(ownerStatus().relayClosed).toBeFalsy();
    issue="disabled";
    vi.advanceTimersByTime(1000);pulse();
    await vi.waitFor(()=>expect(ownerStatus().relayClosed).toBe(true));
    connected=true; revision++; issue=undefined;
    vi.advanceTimersByTime(1000);pulse();
    await vi.waitFor(()=>expect(ownerStatus().relayReady).toBe(true));
    expect(ownerStatus().relayClosed).toBe(false);
    fake.events.get("remote-relay://profile")?.({payload:{scope:ownerStatus().share?.id,profile:{...profile,limits:{...profile.limits,remote:"view"}}}});
    expect(ownerStatus().profile?.limits?.remote).toBe("view");
    const clear=bindOwner(()=>undefined);
    await vi.waitFor(()=>expect(actions.at(-1)).toBe("stop"));
    expect(fake.events.size).toBe(0);
    expect(ownerStatus().share).toBeUndefined();
    clear();
  }finally{vi.useRealTimers();off();await disconnect(true);localStorage.clear()}
});

it("無料で共有できる台数を超えたら、使っていない PC を外す場所と、有料なら増えることを伝える",async()=>{
  const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"PC",workspace:"D:/sample",now:20});
  const run=emptyRun(office);
  const off=bindOwner(()=>({office,run,available:true,dispatch:()=>true}));
  fake.invoke.mockImplementation(async(cmd,args)=>{
    if(cmd!=="owner_link")return true;
    if(args.request.action==="share")throw "CONNECTION_PCS";
    return {phase:"paired",host:"pc",kept:true,grants:[],limits:{remote:"control",outside:true,askOnly:false}};
  });
  try{
    await refreshOwner(true);
    expect(await startSharing(ownerTarget(office),false)).toBe(false);
    expect(ownerStatus().share).toBeUndefined();
    expect(ownerStatus().error).toMatch(/3台まで.*外して.*有料.*20台|three PCs.*remove one.*paid.*20 PCs/);
  }finally{
    await disconnect(true);
    off();
  }
});
