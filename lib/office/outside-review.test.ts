import { beforeEach, expect, it, vi } from "vitest";
import { emptyRun, leadOf } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { outsideGrant, outsideReview, deliverOutside, type ExternalRequest } from "./outside-review";
import type { OwnerContext } from "./owner-view";
import type { OfficeInput } from "./types";

const keys=vi.hoisted(()=>({access:"current"}));
vi.mock("./owner-view",async load=>{
  const real=await load<typeof import("./owner-view")>();
  return {...real,ownerAccess:()=>keys.access};
});
vi.mock("../agent-mcp",async load=>{
  const real=await load<typeof import("../agent-mcp")>();
  return {...real,mcpSession:()=>({extra:[]})};
});
beforeEach(()=>{keys.access="current"});
function setup(){
  const office=buildOffice({template:OFFICE_TEMPLATES[0],provider:"codex",name:"my work",workspace:"C:/sample",now:20});
  office.autoLevel="ask";
  const run=emptyRun(office),sent:OfficeInput[]=[];
  const launch=vi.fn<NonNullable<OwnerContext["launch"]>>().mockReturnValue([true]);
  const ctx:OwnerContext={office,run,available:true,dispatch:a=>{sent.push(a);return true},launch};
  const lead=leadOf(office)!;
  lead.manual="私の作業の決まり";
  const grant=outsideGrant(ctx,true)!;
  const request=(action:string,args:Record<string,unknown>={threadId:"current"}):ExternalRequest=>({
    kind:"conversation_tool",action,request_id:"r",session_id:"s",arguments:args,expires_at:100});
  const preview=(call:ExternalRequest)=>outsideReview(ctx,grant,call,"a".repeat(24));
  return {ctx,sent,lead,request,grant,launch,preview,run,office};
}
it("接続先のアプリに、古い個別指示の引用や現行の指示の一部を出さない",()=>{
  const {ctx,lead,run,preview,request}=setup();
  lead.manual="資料を点検\n期日は金曜";
  run.log=[
    {kind:"lead",id:"a",staffId:lead.id,at:1,text:"こちらは公開用"},
    {kind:"lead",id:"b",staffId:lead.id,at:2,text:"前の指示",privateQuote:true},
    {kind:"lead",id:"c",staffId:lead.id,at:3,text:"期日は金曜"},
  ];
  const call=request("thread_read");
  // 個別指示が変わったため、変更前の許可では何も出さない。
  expect(preview(call)).toBeUndefined();
  const current=outsideGrant(ctx,true)!;
  const reply=outsideReview(ctx,current,call,"a".repeat(24));
  expect(JSON.parse(reply!.output).messages).toEqual([{role:"assistant",text:"こちらは公開用"}]);
});

it("本人が送った指示と取りまとめ役の返事だけを確認に出し、途中経過や取り込みを省く",()=>{
  const {lead,run,preview,request}=setup();
  for(const [i,text] of ["正常な返事","API key: sample","私の作業の決まり","作業記録","中断","持ち帰り","C:/work/data","添付","別の担当","見えない\u200b文","内部報告","窓口"].entries()){
    run.log.push({kind:i===10?"system":i===11?"question":"lead",id:String(i),staffId:i===8?"other":lead.id,text,at:i,
      workOnly:i===3,stopped:i===4?true:undefined,mergedReply:i===5?{from:"other",createdAt:1,message:"m"}:undefined,manualAttachment:i===7});
  }
  run.log.push({kind:"boss",id:"b",staffId:null,text:"確認の記録",at:12},{kind:"boss",id:"c",staffId:null,text:"本人の質問",instruction:true,at:13});
  expect(JSON.parse(preview(request("thread_read"))!.output).messages).toEqual([{role:"assistant",text:"正常な返事"},{role:"user",text:"本人の質問"}]);
});
it("読み取り専用からの送信・別スレッド・命令・隠し文字・機密・設定変更を受け付けない",()=>{
  const {ctx,request,preview,office}=setup();
  const read=outsideGrant(ctx,false)!;
  const call=request("thread_send",{threadId:"current",text:"こんにちは"});
  expect(outsideReview(ctx,read,call,"")).toBeUndefined();
  for(const text of ["/compact"," /clear","秘密鍵: ab","メール\u200e","x".repeat(4001)," ","D:\\private.txt"]) {
    expect(preview(request("thread_send",{threadId:"current",text}))).toBeUndefined();
  }
  for(const args of [{threadId:"another"},{threadId:"current",mode:"full"},{allProjects:true}]){
    expect(preview(request("thread_configure",args))).toBeUndefined();
  }
  office.autoLevel="tools";
  expect(outsideGrant(ctx,true)).toBeUndefined();
  expect(outsideGrant(ctx,false)).toBeDefined();
});
it("送る前に同じ内容・有効期限・設定・作業状態を確かめる",()=>{
  const {ctx,lead,request,grant,sent,run,preview}=setup();
  const call=request("thread_send",{threadId:"current",text:"本文"});
  const shown=preview(call)!;
  expect(shown.body).toBe("本文");
  expect(deliverOutside(ctx,grant,call,shown,100)).toBe(false);
  call.arguments.text="差し替え";
  expect(deliverOutside(ctx,grant,call,shown,99)).toBe(false);
  call.arguments.text="本文";
  run.busy=true;
  expect(preview(call)).toBeUndefined();
  run.busy=false;
  keys.access="new";
  expect(deliverOutside(ctx,grant,call,shown,99)).toBe(false);
  keys.access="current";
  lead.manual="変更";
  expect(deliverOutside(ctx,grant,call,shown,99)).toBe(false);
  lead.manual="私の作業の決まり";
  expect(deliverOutside(ctx,grant,call,shown,99)).toBe(true);
  expect(sent).toEqual([{t:"boss",text:"本文",at:99}]);
});
it("停止は照合後に確認した同じ仕事だけ。質問への代理回答はできない",()=>{
  const {run,sent,request,preview,ctx,grant}=setup();
  const stop=request("thread_interrupt");
  expect(preview(stop)).toBeUndefined();
  run.busy=true;
  const shown=preview(stop)!;
  run.usage.startedAt=5;
  expect(deliverOutside(ctx,grant,stop,shown,10)).toBe(false);
  expect(deliverOutside(ctx,grant,stop,preview(stop)!,10)).toBe(true);
  expect(sent).toEqual([{t:"stop",at:10}]);
  run.permissions=[{text:"PCだけ"} as typeof run.permissions[number]];
  expect(preview(stop)).toBeUndefined();
  expect(preview(request("question_answer"))).toBeUndefined();
  expect(preview(request("thread_wait"))?.output).not.toContain("PCだけ");
});
it("新しい会話は同じフォルダの確認付きで開始し、元の個別指示や会話を渡さない",()=>{
  const {ctx,request,grant,office,launch,preview}=setup();
  const call=request("thread_launch",{projectId:"current",text:"読み方を考える"});
  const shown=preview(call)!;
  expect(shown.launch?.workspace).toBe(office.workspace);
  expect(shown.launch?.autoLevel).toBe("ask");
  expect(shown.launch?.staff.every(s=>!s.manual)).toBe(true);
  expect(deliverOutside(ctx,grant,call,shown,80)).toBe(true);
  expect(launch).toHaveBeenCalledOnce();
  expect(JSON.stringify(launch.mock.calls[0][1])).not.toContain("私の作業の決まり");
  expect(shown.output).not.toContain(office.workspace);
});
