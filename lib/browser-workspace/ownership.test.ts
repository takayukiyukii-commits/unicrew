import { beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceTool } from "../office/workspace-scope";
import type { OfficeRun } from "../office/types";
import { PreviewDesk, previewUrl } from "../office/preview-desk";
import { previewAction } from "../office/preview-tools";
import { publicInspector, inspectionScope, inspectionAllowed } from "./inspection";
import { planInspection } from "../site-inspection/boundary";
import { counts, flags } from "../site-inspection/types";
import { jobKey } from "./ownership";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(), operate: vi.fn(), watch: vi.fn(), review: vi.fn(), stop: vi.fn(), login: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({invoke: mock.invoke}));
vi.mock("../web-view", () => ({operate: mock.operate, onPageUpdate: mock.watch}));
vi.mock("../office/workspace-scope", async original => ({
  ...await original<typeof import("../office/workspace-scope")>(), sameMembers: (tool:WorkspaceTool) => tool.current(),
}));

const source = new URL("https://shop.example.org/page");
const current = (id?:string) => ({
  officeId:"office", jobId:id, jobRev:1, staff:{lead:{status:"working"}}, usage:{startedAt:1},
} as unknown as OfficeRun);
function setup() {
  const desk = new PreviewDesk(mock.stop, mock.login);
  let run = current("job-1766746801000-example");
  const job = desk.jobFor(run,"lead")!;
  const tab = desk.add(source,job)!;
  tab.connected("ucp-main-first");
  tab.visible("ucp-main-first");
  tab.status({url:source.href,back:false,forward:false});
  tab.update("ready");
  const call = (action:string,args:object = {}) => previewAction({
    office:{id:"office"}, staff:{id:"lead",lead:true}, current:()=>true,
    locale:"ja", getRun:()=>run, preview:()=>desk, settings:()=>({browserTools:true}),
    review:mock.review, call:{action,arguments:args},
  } as unknown as WorkspaceTool, []);
  const change = (next:OfficeRun) => {run=next;desk.reconcile(run);};
  const request = {site:source.origin,job:job.id,profile:"work",connectionID:crypto.randomUUID()};
  return {desk,job,tab,call,change,request};
}
beforeEach(() => {
  vi.resetAllMocks();
  mock.review.mockResolvedValue(true);
});

it.each(["ready","cancelled","blocked","expired","job","hidden","moved","timeout"] as const)(
  "点検の通知待ちを終えるとき、同じ枠で許可が続くときだけ読み取る（%s）",async kind=>{
    vi.useFakeTimers({toFake:["Date","performance","setTimeout","clearTimeout"]});
    try {
      const {desk,tab,change}=setup();
      const [request]=planInspection(inspectionScope(tab),[source.href]);
      const controller=new AbortController();
      const dispose=vi.fn();
      let notify:(event:object)=>void=()=>{};
      let view="";
      mock.watch.mockImplementation(async cb=>{notify=cb;return dispose;});
      mock.operate.mockImplementation(async (id,op)=>{
        if (op.action==="open") view=id;
        return {url:request.url};
      });
      mock.invoke.mockResolvedValue({ok:true,facts:Object.fromEntries([
        ...counts.map(k=>[k,1]), ...flags.map(k=>[k,true]),
      ])});
      const result=publicInspector(desk,tab)(request,controller.signal);
      await vi.advanceTimersByTimeAsync(1);
      expect(view).toMatch(/^uci-/);
      notify({id:"uci-other",state:"ready"});
      await vi.advanceTimersByTimeAsync(1);
      expect(mock.operate.mock.calls.map(([,op])=>op.action)).toEqual(["open"]);
      if (kind==="cancelled") controller.abort();
      if (kind==="expired") vi.setSystemTime(request.expiresAt);
      if (kind==="job") change(current("job-1766746801001-next"));
      if (kind==="hidden") desk.minimize();
      if (kind==="blocked") notify({id:view,state:"blocked"});
      if (kind!=="timeout" && kind!=="cancelled" && kind!=="hidden") notify({id:view,state:"ready"});
      if (kind==="moved") notify({id:view,state:"loading"});
      await vi.advanceTimersByTimeAsync(kind==="timeout"?15_040:kind==="hidden"?80:0);
      expect(dispose).toHaveBeenCalledTimes(1);
      notify({id:view,state:"ready"});
      expect(mock.operate.mock.calls.filter(([,op])=>op.action==="close")).toEqual([[view,{action:"close"}]]);
      expect(mock.invoke).toHaveBeenCalledTimes(kind==="ready"?1:0);
      expect(vi.getTimerCount()).toBe(0);
      if (kind==="ready") expect((await result).ok).toBe(true);
      else expect(await result).toEqual({ok:false,reason:kind==="job"||kind==="hidden"?"scope":kind==="moved"?"blocked":kind});
    } finally {vi.useRealTimers();}
  },
);

it("既存の仕事番号と未採番の開始時刻を区別し、停止・版変更・番号なしでは許可を引き継がない",()=>{
  const run = current();
  const desk = new PreviewDesk();
  const owner = desk.jobFor(run,"lead")!;
  expect(owner.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(desk.jobFor({...run},"lead")).toBe(owner);
  expect(desk.jobFor(current("1"),"lead")).not.toBe(owner);
  expect(desk.jobFor({...run,jobRev:2},"lead")).not.toBe(owner);
  expect(jobKey({...run,stopping:["lead"]},"lead")).toBeUndefined();
  expect(jobKey({...run,usage:{...run.usage,startedAt:null}},"lead")).toBeUndefined();
  expect(jobKey(run,"other")).toBeUndefined();
  const turn: NonNullable<OfficeRun["leadTurn"]>={id:"turn-1",job:"one",rev:1,ctx:1,at:1,results:[]};
  expect(jobKey({...current("one"),leadTurn:turn},"lead")).toBeDefined();
  expect(jobKey({...current("two"),leadTurn:turn},"lead")).toBeUndefined();
  expect(jobKey({...current("one"),leadTurn:{...turn,rev:2}},"lead")).toBeUndefined();
});

it("本人と別Jobのタブを一覧・既定値・指定・終了時の片付けから除く",async()=>{
  const {desk,tab,job,call,change} = setup();
  const other = desk.add(source,desk.jobFor(current("other"),"lead"),true)!;
  const kept = desk.add(source,job,true)!;
  kept.pinned=true;
  expect(desk.openPersonal(source.origin)).toBe(true);
  const human=desk.selected!;
  expect(human.page.personal).toBe(true);
  const info=JSON.parse((await call("preview_list"))[1]);
  expect(info.active).toBeNull();
  expect(info.tabs.map((v:{tab:string})=>v.tab)).toEqual([tab.key,kept.key]);
  for (const target of [other,human,kept]) expect((await call("preview_close",{tab:target.key}))[0]).toBe(false);
  expect(mock.review).toHaveBeenCalledTimes(1);
  change(current("other"));
  expect(desk.tabs).toEqual([other,kept,human]);
  expect(kept.stopped).toBe(true);
  expect(human.stopped).toBe(false);
  expect(desk.selected).toBe(human);
});

it("背景の依頼を見せずに読み、画像・録画と確認中に入れ替わった操作を拒む",async()=>{
  const {desk,tab,call}=setup();
  const hidden=desk.add(source,tab.job,true)!;
  hidden.connected("ucp-main-hidden");
  hidden.status({url:source.href,back:false,forward:false});
  mock.invoke.mockResolvedValue({ok:true,text:"Hello"});
  expect((await call("preview_snapshot",{tab:hidden.key}))[0]).toBe(true);
  expect(mock.invoke).toHaveBeenCalledWith("inspect_page",expect.objectContaining({id:hidden.surface,background:true}));
  expect(desk.selected).toBe(tab);
  expect(await call("preview_snapshot",{tab:hidden.key,image:true})).toEqual([false,expect.stringContaining("本人")]);
  expect((await call("preview_recording_start",{tab:hidden.key}))[0]).toBe(false);
  mock.review.mockImplementationOnce(async()=>{desk.focus(hidden);return true;});
  expect((await call("preview_snapshot",{tab:hidden.key}))[0]).toBe(false);
  expect(mock.invoke).toHaveBeenCalledTimes(1);
});

it.each(["stopped","working","background","changed"] as const)(
  "終了した仕事のタブだけを残した状態では次の仕事を前面で開ける（%s）",async kind=>{
    const {desk,tab,change,call}=setup();
    if (kind!=="working") change(current("next"));
    let selected=tab;
    if (kind==="changed") mock.review.mockImplementationOnce(async()=>{
      selected=desk.add(new URL("https://personal.example.org/"))!;
      return true;
    });
    const url="https://next.example.org/";
    const off=desk.subscribe(()=>{
      const added=desk.tabs.at(-1)!;
      if (added.initial===url && !added.state.url) added.status({url,back:false,forward:false});
    });
    try {
      const [ok,message]=await call("preview_open",{url,background:kind==="background"});
      expect(ok).toBe(true);
      expect(JSON.parse(message).background).toBe(kind!=="stopped");
      expect(desk.selected).toBe(kind==="stopped"?desk.tabs.at(-1):selected);
      expect(desk.tabs).toContain(tab);
    } finally {off();}
  },
);

it("前面を奪わず、最後の背景タブまで利用者の選択だけで開く",()=>{
  const desk=new PreviewDesk();
  const first=desk.add(source,undefined,true)!;
  expect(desk.minimized).toBe(true);
  const second=desk.add(source,undefined,true)!;
  expect(desk.selected).toBe(first);
  expect(desk.focus(second)).toBe(true);
  expect(desk.minimized).toBe(false);
});

it("本人への返事待ちは維持し、並行Jobへの切替は接続と録画だけ止め、復帰した仕事にタブを戻す",()=>{
  const {desk,job,tab,request,change}=setup();
  const same=current("job-1766746801000-example");
  same.staff.lead.status="idle";
  same.staff.lead.started=true;
  tab.authorize(request);
  change(same);
  expect(tab.protected).toBe(true);
  const next=current("second");
  next.jobs=[{id:same.jobId!,rev:1,at:1,staff:[]}];
  change(next);
  expect(mock.stop).toHaveBeenCalledWith(job.id);
  expect(tab.parked).toBe(true);
  expect(tab.protected).toBe(false);
  change(same);
  expect(tab.parked).toBe(false);
  expect(desk.jobFor(same,"lead")).toBe(job);
  expect(desk.byId(tab.key,job)).toBe(tab);
  same.staff.lead.started=false;
  change(same);
  expect(tab.stopped).toBe(true);
});

it("ログインの4項目は本人が選んだ接続と完全一致だけを通し、結果に付加された秘密を破棄",async()=>{
  const {desk,tab,request,call}=setup();
  tab.connection=Object.assign({...request},{extra:"DO_NOT_SHARE"});
  expect(JSON.parse((await call("preview_status"))[1]).tabs[0].loginRequest).toEqual(request);
  expect(tab.authorize({...request,connectionID:crypto.randomUUID()})).toBe(false);
  tab.connection=request;
  for (const invalid of [{profile:"default"},{job:"another"},{site:"https://else.example.org"},
    {connectionID:"other"},{password:"DO_NOT_SHARE"}]) {
    expect(JSON.parse((await call("request_login",{...request,...invalid}))[1])).toEqual({status:"stopped"});
  }
  expect(mock.login).not.toHaveBeenCalled();
  mock.login.mockResolvedValue({status:"success",password:"DO_NOT_SHARE"});
  expect(await call("request_login",request)).toEqual([true,'{"status":"success"}']);
  expect(mock.login).toHaveBeenCalledWith(request);
  expect(tab.page.workspace).toEqual(request);
  tab.status({url:source.origin+"/private",back:true,forward:true});
  expect(tab.summary()).toMatchObject({url:source.origin,back:false,forward:false});
  for (const [name,params] of [["snapshot",{}],["snapshot",{image:true}],["evaluate",{expression:"document.title"}],
    ["act",{op:"click",selector:"button"}],["recording_start",{}],["close",{tab:tab.key}]] as const) {
    expect((await call("preview_"+name,params))[0]).toBe(false);
  }
  expect(mock.invoke).not.toHaveBeenCalled();
  desk.minimize();
  expect(mock.stop).toHaveBeenCalledWith(tab.job.id);
  expect(tab.page.workspace).toBeUndefined();
  expect(tab.detached).toBe(true);
  expect(JSON.stringify(tab.history)).not.toContain("DO_NOT_SHARE");
});

it("ログイン中の別タブ移動・仕事終了・権限解除で停止し、遅れて届いた成功を捨てる",async()=>{
  for (const action of ["switch","end","clear","revoke"]) {
    const {desk,tab,request,call,change}=setup();
    tab.connection=request;
    mock.login.mockImplementationOnce(async()=>{
      expect(tab.login).toBe("waiting");
      expect((await call("preview_snapshot"))[0]).toBe(false);
      if (action==="switch") desk.focus(desk.add(source,tab.job,true)!);
      else if (action==="end") change(current("second"));
      else if (action==="clear") desk.clear();
      else tab.disconnect("expired");
      return {status:"success"};
    });
    expect(JSON.parse((await call("request_login",request))[1])).toEqual({status:"stopped"});
    expect(tab.protected).toBe(false);
    expect(mock.stop).toHaveBeenCalledWith(tab.job.id);
  }
});

it("認証の戻り値・符号化された引数名を保護し通常の検索だけを受け取る",()=>{
  for (const suffix of ["?access%5ftoken=value","#return?auth=value","?%63ode=value","?STATE=x","?id_token=value",
    "?sessionId=test","?passcode=test","/oauth/callback"]) expect(previewUrl(source.href+suffix)).toBeUndefined();
  expect(previewUrl(source.href+"?q=ok")?.href).toBe(source.href+"?q=ok");
});

it("前回と違う要素は再取得と共有を確認し、候補の番号だけを示して止める",async()=>{
  const {tab,call}=setup();
  tab.references.set("#button",{tag:"button",label:"Same"});
  mock.invoke.mockResolvedValueOnce({ok:true,expected:"changed",target:{tag:"button",label:"Changed"}})
    .mockResolvedValueOnce({ok:true,controls:[{tag:"button",label:"DO_NOT_SHARE",selector:"#else"},{tag:"button",label:"Same"}]});
  const [ok,message]=await call("preview_act",{tab:tab.key,op:"click",selector:"#button"});
  expect(ok).toBe(false);
  expect(JSON.parse(message).candidates[0]).toEqual({ordinal:2,role:"button",sameLabel:true});
  expect(message).not.toMatch(/DO_NOT_SHARE|#else|Changed/);
  expect(mock.review.mock.calls.map(([purpose])=>purpose)).toEqual(["run","share"]);
  expect(mock.invoke.mock.calls.some(([,arg])=>"expected" in arg.request)).toBe(false);
});

it("再取得を断ったときや対象タブを停止したときに再操作しない",async()=>{
  const {tab,call}=setup();
  tab.references.set("#button",{tag:"button",label:"Old"});
  mock.invoke.mockResolvedValue({ok:false,stale:true});
  mock.review.mockResolvedValueOnce(false);
  expect((await call("preview_act",{tab:tab.key,op:"click",selector:"#button"}))[0]).toBe(false);
  expect(mock.invoke).toHaveBeenCalledTimes(1);
  mock.review.mockImplementationOnce(async()=>{tab.suspend();return true;});
  expect((await call("preview_act",{tab:tab.key,op:"click",selector:"#button"}))[0]).toBe(false);
  expect(mock.invoke).toHaveBeenCalledTimes(2);
});

it("他サイトの点検は同じ仕事の本人が選択したタブだけ許可し、閉じたら返答を破棄する",async()=>{
  const {desk,tab}=setup();
  const other=desk.add(new URL("https://two.example.org/"),tab.job,true)!;
  other.update("ready");
  const [request]=planInspection(inspectionScope(other),[other.origin]);
  const signal=new AbortController().signal;
  expect(await publicInspector(desk,tab)(request,signal)).toEqual({ok:false,reason:"scope"});
  expect(mock.operate).not.toHaveBeenCalled();
  let notify:(event:object)=>void=()=>{};
  mock.watch.mockImplementation(async(cb)=>{notify=cb;return ()=>{};});
  mock.operate.mockImplementation(async(id,op)=>{
    if (op.action==="open") notify({id,state:"ready"});
    return {url:request.url};
  });
  mock.invoke.mockImplementationOnce(async()=>{desk.close(other);return {ok:true};});
  expect(await publicInspector(desk,tab,[other])(request,signal)).toEqual({ok:false,reason:"scope"});
  expect(mock.operate.mock.calls.at(-1)?.[1]).toEqual({action:"close"});
});

it("点検期限を再表示で延長せず、取得中に失効した応答も破棄する",async()=>{
  const {desk,tab}=setup();
  const inspect=publicInspector(desk,tab);
  const [request]=planInspection(inspectionScope(tab),[source.href]);
  const signal=new AbortController().signal;
  expect(inspectionAllowed(desk,tab,[],request)).toBe(true);
  expect(await inspect({...request,expiresAt:request.expiresAt+1},signal)).toEqual({ok:false,reason:"scope"});
  expect(mock.operate).not.toHaveBeenCalled();
  let notify:(event:object)=>void=()=>{};
  mock.watch.mockImplementation(async(cb)=>{notify=cb;return ()=>{};});
  mock.operate.mockImplementation(async(id,op)=>{
    if (op.action==="open") notify({id,state:"ready"});
    return {url:source.href};
  });
  const now=vi.spyOn(Date,"now");
  try {
    mock.invoke.mockImplementationOnce(async()=>{now.mockReturnValue(request.expiresAt);return {ok:true};});
    expect(await inspect(request,signal)).toEqual({ok:false,reason:"expired"});
    expect(inspectionAllowed(desk,tab,[],request)).toBe(false);
    expect(inspectionScope(tab).expiresAt).toEqual(request.expiresAt);
    expect(await inspect(request,signal)).toEqual({ok:false,reason:"expired"});
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    expect(mock.operate.mock.calls.at(-1)?.[1]).toEqual({action:"close"});
  } finally { now.mockRestore(); }
});

it("本人の確認待ちのタブをしまうと、元のページも本人が選ぶまで開き直さない",()=>{
  const {desk,job,tab,request}=setup();
  tab.connection=request;
  tab.login="waiting";
  desk.minimize();
  desk.focus(tab);
  expect(tab.detached).toBe(true);
  expect(tab.login).toBe("stopped");
  expect(mock.stop).toHaveBeenCalledWith(job.id);
  tab.reopen();
  expect(tab.detached).toBe(false);
  expect(tab.page.workspace).toBeUndefined();
});

it("一時点検は公開URL・区画・Jobと前後の移動を確認し、失敗時にも当該枠だけ閉じる",async()=>{
  const {desk,tab}=setup();
  const inspect=publicInspector(desk,tab);
  const [request]=planInspection(inspectionScope(tab),[source.href]);
  const signal=new AbortController().signal;
  expect(await inspect({...request,jobId:"other"},signal)).toEqual({ok:false,reason:"scope"});
  expect(mock.operate).not.toHaveBeenCalled();
  let notify:(event:object)=>void=()=>{};
  mock.watch.mockImplementation(async(cb)=>{notify=cb;return ()=>{};});
  let address=source.href;
  mock.operate.mockImplementation(async(id,op)=>{
    if (op.action==="open") notify({id,state:"ready"});
    return {url:address};
  });
  const raw={ok:true,facts:Object.fromEntries([...counts.map(k=>[k,1]), ...flags.map(k=>[k,true])]),secret:"DO_NOT_SHARE"};
  mock.invoke.mockResolvedValue(raw);
  const result=await inspect(request,signal);
  expect(result.ok).toBe(true);
  expect(JSON.stringify(result)).not.toContain("DO_NOT_SHARE");
  mock.invoke.mockImplementationOnce(async()=>{address=source.origin+"/redirect";return raw;});
  expect(await inspect(request,signal)).toEqual({ok:false,reason:"scope"});
  expect(mock.operate.mock.calls.filter(([,op])=>op.action==="close")).toHaveLength(2);
  expect(mock.operate.mock.calls.every(([id])=>id.startsWith("uci-"))).toBe(true);
  expect(desk.selected).toBe(tab);
  tab.authorize({site:source.origin,profile:"work",job:tab.job.id,connectionID:crypto.randomUUID()});
  expect(await inspect(request,signal)).toEqual({ok:false,reason:"scope"});
});
