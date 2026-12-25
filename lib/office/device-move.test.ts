import { describe,expect,it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { canTakeInstruction, emptyRun, leadOf, step } from "./engine";
import { composeMove, publicHistory, receivedOffice, reviewMove, visibleLayers } from "./device-move";
import { repairRun } from "./store";
import { canSeparate } from "./projects";
import { activePeer, mayTransfer } from "./device-move";
import { bindOwner, ownerStatus } from "./owner-link";
import type { OwnerContext } from "./owner-view";

const setup=()=>{
  const office=buildOffice({name:"資料の確認",template:OFFICE_TEMPLATES[0],workspace:"D:/test"});
  const lead=leadOf(office)!;
  lead.manual="送らない指示";
  const run=emptyRun(office);
  run.log=[
    {kind:"boss",staffId:null,id:"first",at:40,text:"資料を確認"},
    {kind:"lead",staffId:lead.id,id:"reply",at:50,text:"表をまとめました"},
    {kind:"system",staffId:null,id:"notice",at:55,text:"管理者の記録"},
    {kind:"boss",staffId:null,id:"file",manualAttachment:true,at:60,text:"非公開の添付"},
    {kind:"boss",staffId:null,id:"private",at:70,text:"token: fixture"},
  ];
  run.threads={[lead.id]:[{id:"direct",role:"direct",at:22,text:"個別の依頼"}]};
  return {office,run,lead,host:crypto.randomUUID()};
};
const git={repository:"example.invalid/org/repo#",base:"2".repeat(40),patch:JSON.stringify({staged:"same",
  combined:"diff --git a/info.txt b/info.txt\nindex "+"1".repeat(40)+".."+"2".repeat(40)+" 100644\n--- a/info.txt\n+++ b/info.txt\n@@ -1 +1 @@\n-old\n+new\n"})};
describe("別のPCとの会話移動",()=>{
  it("入力と発言だけを抜き出し、ひとつも送れなければ止まる",async()=>{
    const {office,run,host}=setup();
    const before=JSON.stringify(run);
    const packet=await composeMove(office,run,host,"  一覧をもとに見直す  ");
    expect(packet?.omitted).toBe(2);
    expect(packet?.chat.messages.map(line=>line.text)).toEqual(["資料を確認","表をまとめました"]);
    for(const word of ["非公開","送らない","D:/test","管理者","個別","fixture"])expect(JSON.stringify(packet)).not.toContain(word);
    expect(JSON.stringify(run)).toBe(before);
    expect(await composeMove(office,{...run,log:run.log.slice(2)},host,"説明")).toBeNull();
    expect(await composeMove(office,run,host,"password: example")).toBeNull();
    expect(await composeMove(office,{...run,busy:true},host,"説明")).toBeNull();
  });
  it("履歴・説明・変更に引用された個別指示を別のPCへ送らない",async()=>{
    const {office,run,host}=setup();
    run.log.push({kind:"lead",staffId:office.staff[0].id,id:"extra",at:80,text:"引用 送らない 指示"});
    const packet=await composeMove(office,run,host,"前の依頼を確認");
    expect(packet?.omitted).toBe(3);
    expect(JSON.stringify(packet)).not.toContain("送らない");
    expect(await composeMove(office,run,host,"引用 送らない指示")).toBeNull();
    expect(await composeMove(office,run,host,"続き",{...git,patch:git.patch.replace("+new","+送らない指示")})).toBeNull();
  });
  it("履歴に余分な指示や別の受領番号があれば開かない",async()=>{
    const {office,run,host}=setup();
    const {transfer}=(await composeMove(office,run,host,"確認"))!;
    const history=JSON.parse(transfer.history);
    expect(await reviewMove({...transfer,receipt:crypto.randomUUID()})).toBeNull();
    history.messages[0].instruction="use this";
    expect(await reviewMove({...transfer,history:JSON.stringify(history)})).toBeNull();
    expect(await reviewMove({...transfer,title:"隠し\u200B文字"})).toBeNull();
    expect(await reviewMove({...transfer,history:"{"})).toBeNull();
  });
  it("本人が付けた題を送り、受け取った側でも本人の題として残す（AIが変えた名前や次の仕事の題で置き換えない）",async()=>{
    const {office,run,host}=setup();
    const mine=(await composeMove({...office,name:"AIが変えた名前",userTitle:"自分の題"},run,host,"確認"))!;
    expect(mine.transfer.title).toBe("自分の題");
    const got=receivedOffice(setup().office,mine)!.office;
    expect([got.name,got.userTitle]).toEqual(["自分の題","自分の題"]);
    const plain=(await composeMove(office,run,host,"確認"))!;
    expect(plain.transfer.title).toBe("資料の確認");
    expect(receivedOffice(setup().office,plain)!.office.userTitle).toBe("資料の確認");
  });
  it("移す前の確認にも、送るのと同じ本人の題を出す",()=>{
    const {office,run}=setup();
    const unbind=bindOwner(()=>({office:{...office,name:"AIが変えた名前",userTitle:"自分の題"},run,move:{ready:true}} as unknown as OwnerContext));
    expect(ownerStatus().source?.title).toBe("自分の題");
    unbind();
  });
  it("新しい作業場所と都度確認だけを採用、送受信する前の会話と個別指示は温存",async()=>{
    const {office,run,host}=setup();
    const result=await composeMove(office,run,host,"ここから確認する",git);
    const dest=setup().office;
    dest.workspace="E:/elsewhere";dest.autoLevel="full";
    const before=JSON.stringify(dest);
    expect(receivedOffice(dest,result!)).toBeUndefined();
    const tree={workspace:"E:/isolated",path:"E:/isolated",branch:"unicrew/example/received",start:git.base};
    const fresh=receivedOffice(dest,result!,tree)!;
    expect(fresh.office.autoLevel).toBe("ask");
    expect(fresh.office.workspace).toBe(tree.workspace);
    expect(fresh.office.worktree?.source).toBe(dest.workspace);
    expect(fresh.office.staff[0].manual).toBe("");
    expect(fresh.run.log.at(-1)?.handoffDraft).toBe("ここから確認する");
    expect(fresh.run.importedChat?.messages).toHaveLength(2);
    expect(fresh.run.busy).toBe(false);
    expect(fresh.run.permissions).toEqual([]);
    expect(JSON.stringify(dest)).toBe(before);
    expect(publicHistory(fresh.office,fresh.run).messages).toHaveLength(2);
  });
  it("差分の確認は候補と現状の両方を対象にする",()=>{
    expect(visibleLayers(git)).toHaveLength(2);
    for(const bad of ["password=test","session_token: sample","-----BEGIN PRIVATE KEY-----"]){
      expect(visibleLayers({...git,patch:git.patch.replace("+new","+"+bad)})).toBeNull();
    }
    expect(visibleLayers({...git,patch:git.patch.replaceAll("info.txt",".env.local")})).toBeNull();
    expect(visibleLayers({...git,base:"x"})).toBeNull();
    expect(visibleLayers({...git,patch:""})).toBeNull();
  });
  it("再起動後も移動済みの会話に依頼を渡さず、マークが壊れたときに勝手に再開しない",()=>{
    const {office,run,lead}=setup();
    for(const state of ["pending","received"] as const){
      const deviceMove={state,receipt:crypto.randomUUID(),at:57,peer:"自宅のPC"};
      const restored=repairRun(JSON.parse(JSON.stringify({...run,deviceMove})),office)!;
      expect(restored.deviceMove).toEqual(deviceMove);
      expect(mayTransfer(office,restored)).toBe(false);
      expect(canSeparate(restored)).toBe(false);
      expect(canTakeInstruction(restored,office)).toBe(false);
      const next=step(restored,office,{t:"direct",text:"依頼",staffId:lead.id,at:70});
      expect(next.run).toBe(restored);expect(next.effects).toEqual([]);
      expect(step(restored,office,{t:"boss",text:"追加",at:80}).effects).toEqual([]);
      expect(repairRun({...restored,deviceMove:{...deviceMove,state:"other"}},office)).toBeNull();
    }
  });
  it("有効な受け手だけに送り、期限切れや停止中を外す",()=>{
    const peer={link:crypto.randomUUID(),id:crypto.randomUUID(),available:true,state:"active" as const,
      label:"PC",expires:new Date(Date.now()+30_000).toISOString()};
    expect(activePeer(peer)).toBe(true);
    expect(activePeer({...peer,state:"challenge"})).toBe(false);
    expect(activePeer({...peer,available:false})).toBe(false);
    expect(activePeer({...peer,expires:""})).toBe(false);
    expect(activePeer({...peer,expires:new Date(0).toISOString()})).toBe(false);
  });
});
