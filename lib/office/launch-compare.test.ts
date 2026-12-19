import {beforeEach,describe,expect,it,vi} from "vitest";
import {comparisonFor,comparisonMark,originalComparison,planComparison,planCurrent,runComparison,unchangedStart,type Alternative,type ComparisonPlan} from "./launch-compare";
import {emptyRun} from "./engine";
import {isolatedConversation} from "./projects";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import {currentBranch,worktreeBases,workspaceStatus} from "../tauri";
import type {AppSettings} from "../types";

vi.mock("../tauri",async old=>({...await old<typeof import("../tauri")>(),
  currentBranch:vi.fn(),worktreeBases:vi.fn(),workspaceStatus:vi.fn()}));
const settings={authMode:"subscription",worktreePrefix:"dev"} as AppSettings;
const base={reference:"refs/heads/main",commit:"d".repeat(40)};
function fixture(){
  const source=buildOffice({name:"親",provider:"claude",workspace:"D:/source",template:OFFICE_TEMPLATES[0]});
  source.autoLevel="full";
  const person=source.staff[0];
  source.staff=[
    {...person,id:"owner",manual:"PRIVATE SOURCE INSTRUCTIONS"},
    {...person,id:"c",lead:false,provider:"codex",modelChoice:{model:"gpt-6.3-astra",effort:"low"},manual:"PRIVATE SECOND INSTRUCTIONS"},
    {...person,id:"t",lead:false,provider:"claude",model:"haiku",manual:"PRIVATE THIRD INSTRUCTIONS"},
  ];
  const ids=source.staff.map(s=>s.id);
  const plan=planComparison(source,settings,base,ids,"同じ計算をして")!;
  return {plan,source,ids};
}
function create(plan:ComparisonPlan,item:Alternative,index:number,workspace="D:/"+item.office.id){
  const next=isolatedConversation(item.office,item.office.id,item.office.name,
    {workspace,path:workspace,branch:item.branch,start:base.commit},22,plan.options);
  next.comparison=comparisonMark(plan,index);
  return next;
}
beforeEach(()=>{localStorage.clear();vi.clearAllMocks()});
describe("同じ依頼で作った案を比べる",()=>{
  it("元の進め方、履歴や個別手順を継がず、同じコミットと選んだモデルのまま独立させる",()=>{
    const {source,plan}=fixture();
    expect(plan.choices).toHaveLength(3);
    expect(plan.text).toBe("同じ計算をして");
    expect(plan.options).toMatchObject({base,submodules:"none",fromRemote:false});
    expect(plan.choices[1].office.staff[0].modelChoice).toEqual({model:"gpt-6.3-astra",effort:"low"});
    expect(plan.choices[2].office.staff[0].model).toBe("haiku");
    expect(new Set(plan.choices.map(c=>c.branch)).size).toBe(3);
    for(const [i,c] of plan.choices.entries()){
      expect(c.office.autoLevel).toBe("ask");
      expect(c.office.staff).toHaveLength(1);
      expect(c.office.staff[0].manual).toBe("");
      expect(c.office.staff[0].id).not.toBe(source.staff[i].id);
      expect(JSON.stringify(c)).not.toContain("PRIVATE");
      const child=create(plan,c,i);
      expect(comparisonFor(source,child)).toBe(true);
      expect(comparisonFor({...source,createdAt:source.createdAt+1},child)).toBe(false);
      expect(comparisonFor({...source,folderVisit:"new"},child)).toBe(false);
      expect(comparisonFor(source,{...child,worktreeStart:undefined})).toBe(false);
    }
    expect(planCurrent(plan,settings)).toBe(true);
    expect(planCurrent(plan,{...settings,worktreeParent:"D:/another"})).toBe(false);
    expect(source.autoLevel).toBe("full");
    expect(source.staff[2].manual).toContain("PRIVATE");
  });
  it("元の依頼だけを比べ、後から送った別件や入れ替えた担当の答えは採用しない",()=>{
    const {plan}=fixture(),child=create(plan,plan.choices[1],1);
    const run=emptyRun(child);
    const prompt={id:"first",kind:"boss" as const,staffId:null,text:plan.text,at:1};
    run.log=[prompt];
    expect(originalComparison(child,run)).toBe(true);
    expect(JSON.stringify(child.comparison)).not.toContain(plan.text);
    expect(originalComparison({...child,staff:[{...child.staff[0],cliProfile:"b".repeat(64)}]},run)).toBe(false);
    expect(originalComparison({...child,staff:[{...child.staff[0],modelChoice:{model:"gpt-6.3-astra",effort:"high"}}]},run)).toBe(false);
    expect(originalComparison(child,{...run,log:[{...prompt,text:"新しい依頼"}]})).toBe(false);
    expect(originalComparison(child,{...run,log:[prompt,{...prompt,id:"second"}]})).toBe(false);
    expect(originalComparison(child,{...run,log:[{...prompt,manualAttachment:true}]})).toBe(false);
  });
  it("1人、重複、個別の指示、別課金や見つからない接続先を拒否",()=>{
    const {source,ids}=fixture();
    for(const picks of [["owner"],["c","c"],["c","a"],[...ids,"four"]]){
      expect(planComparison(source,settings,base,picks,"hello")).toBeUndefined();
    }
    for(const body of ["x ".repeat(2100),"private SECOND instructions","/compact","secret: x","hi\u2066there"]){
      expect(planComparison(source,settings,base,ids,body)).toBeUndefined();
    }
    expect(planComparison(source,{...settings,authMode:"apikey"},base,ids,"test")).toBeUndefined();
    source.staff[1].cliProfile="a".repeat(64);
    expect(planComparison(source,settings,base,ids,"test")).toBeUndefined();
    const checked=planComparison(source,settings,base,ids,"test",[{id:"a".repeat(64),provider:"codex",name:"East",custom:false}])!;
    expect(checked.choices[1].label).toContain("East");
    expect(checked.choices[1].office.staff[0].cliProfile).toBe(source.staff[1].cliProfile);
    source.staff[1].provider="antigravity";
    expect(planComparison(source,settings,base,ids,"test")).toBeUndefined();
  });
  it("作成後の変更・ブランチの差し替え・読めないファイル一覧を確認",async()=>{
    const {plan}=fixture(),child=create(plan,plan.choices[0],0);
    vi.mocked(currentBranch).mockResolvedValue(child.worktree!.branch);
    vi.mocked(worktreeBases).mockResolvedValue([{reference:"refs/heads/"+child.worktree!.branch,commit:base.commit}]);
    vi.mocked(workspaceStatus).mockResolvedValue({paths:[],history:null,truncated:false});
    expect(await unchangedStart(child)).toBe(true);
    vi.mocked(workspaceStatus).mockResolvedValue({paths:[],history:null,truncated:true});
    expect(await unchangedStart(child)).toBe(false);
    vi.mocked(workspaceStatus).mockResolvedValue({paths:[{file:"x",staged:false,working:true}],history:null,truncated:false});
    expect(await unchangedStart(child)).toBe(false);
    vi.mocked(workspaceStatus).mockResolvedValue({paths:[],history:null,truncated:false});
    vi.mocked(worktreeBases).mockResolvedValue([{reference:"refs/heads/"+child.worktree!.branch,commit:"c".repeat(40)}]);
    expect(await unchangedStart(child)).toBe(false);
  });
  it("全件登録と確認が済むまで送らず、開始済みの一部を再送しない",async()=>{
    for(const mode of ["missing","overlap","stale","revision","mutated","partial","all"]){
      const {plan}=fixture();
      const order:string[]=[];
      const launch=vi.fn(async()=>{order.push("launch");return mode==="partial"?1:3});
      const status=await runComparison(plan,{
        current:()=>mode!=="stale"||order.length<6,
        create:async(item,i)=>{
          order.push("create");
          if(mode==="missing"&&i===1)return;
          const target=create(plan,item,i,mode==="overlap"?"D:/one":undefined);
          if(mode==="mutated"&&i===2)target.staff[0].manual="other";
          return target;
        },
        verify:async()=>{order.push("verify");return mode!=="revision"},
        launch,
      });
      if(mode==="all"||mode==="partial"){
        expect(order).toEqual(["create","create","create","verify","verify","verify","launch"]);
        expect(status).toEqual({created:3,started:mode==="partial"?1:3});
      }else{
        expect(launch).not.toHaveBeenCalled();
        expect(status.started).toBe(0);
        expect(status.created).toBeGreaterThan(0);
      }
    }
  });
});
