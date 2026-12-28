// @vitest-environment node
import { beforeEach,expect,it,vi } from "vitest";
import { branchUpstream,fetchBranch,githubActivity,githubProject,previewBranch } from "../tauri";
import { changeTopic } from "./github-topic";
import { choices,createPull,downloadPlan,pullLink,pullStatus,pullText,stepError,stepSource,type DeliveryPlan } from "./git-steps";
import type { ChangeStatus } from "./change-review";
import { invoke } from "@tauri-apps/api/core";

vi.mock("../tauri",()=>({branchUpstream:vi.fn(),fetchBranch:vi.fn(),previewBranch:vi.fn(),githubActivity:vi.fn(),githubProject:vi.fn()}));
vi.mock("./github-topic",()=>({changeTopic:vi.fn()}));
vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
const source={workspace:"D:/qa",branch:"feature",head:"a".repeat(40)};
const target={source,transport:"https" as const,repository:"qa/project",database:"D:/qa/.git"};
const plan:DeliveryPlan={target,next:"createPull",remote:{base:"main",baseHead:"b".repeat(40),head:source.head},commits:[],files:[]};
const project={repo:target.repository,searchBranch:"feature"};
const topic={...source,project};
const url="https://github.com/qa/project/pull/7";
const active=()=>true;

beforeEach(()=>{
  vi.clearAllMocks();
  vi.mocked(githubProject).mockResolvedValue(project);
  vi.mocked(githubActivity).mockResolvedValue({items:[],limited:false});
  vi.mocked(invoke).mockResolvedValue(target);
});

it("ファイル選択を省略できず、競合・一覧の途中・曖昧な指定を止める",()=>{
  const status:ChangeStatus={history:{branch:"feature",commits:[{id:source.head,title:"sample"}],comparison:null},
    paths:[{file:"a",staged:true,working:true},{file:"b",staged:false,working:true}],truncated:false};
  expect(stepSource(source.workspace,status)).toEqual(source);
  expect(choices(status,new Set(["b","a"]),"保存")).toEqual([{file:"a",staged:true},{file:"b",staged:false}]);
  for(const text of ["","secret=test","a\nb","x".repeat(73)])expect(choices(status,new Set(["a"]),text)).toBeUndefined();
  expect(choices(status,new Set(),"test")).toBeUndefined();
  expect(choices(status,new Set(["not-here"]),"test")).toBeUndefined();
  expect(choices({...status,truncated:true},new Set(["a"]),"test")).toBeUndefined();
  expect(stepSource(source.workspace,{...status,paths:[{...status.paths[0],conflict:true}]})).toBeUndefined();
});

it("既存PRを重複させず、同じブランチの別の履歴なら中止する",async()=>{
  const pull={number:7,head:source.head,title:"existing",base:"main",url,state:"draft" as const,labels:[],checks:[],changes:null};
  vi.mocked(githubActivity).mockResolvedValueOnce({items:[pull],limited:false});
  expect((await pullStatus(plan,active)).existing).toBe(url);
  vi.mocked(githubActivity).mockResolvedValueOnce({items:[{...pull,head:"unknown"}],limited:false});
  await expect(pullStatus(plan,active)).rejects.toThrow("CHANGED");
  await expect(pullStatus(plan,()=>false)).rejects.toThrow("CHANGED");
  vi.mocked(githubProject).mockResolvedValueOnce({...project,repo:"qa/other"});
  await expect(pullStatus(plan,active)).rejects.toThrow("CHANGED");
  expect(changeTopic).not.toHaveBeenCalled();
});

it("作るのは確認した先の下書きだけ。取り消しと不明な返事を成功扱いしない",async()=>{
  expect(pullLink("qa/project",7,url+"/etc")).toBe(false);
  for(const value of ["password=do-not-post","hidden\u200b","a".repeat(1201)])expect(pullText("title",value)).toBe(false);
  vi.mocked(changeTopic).mockResolvedValueOnce({sent:false});
  expect(await createPull(plan,topic,"title","draft",false)).toBeNull();
  expect(changeTopic).toHaveBeenCalledWith(topic,{action:"createPull",title:"title",body:"draft",base:"main",draft:true},null,false,expect.any(Number));
  vi.mocked(changeTopic).mockResolvedValueOnce({sent:true,url,number:8});
  await expect(createPull(plan,topic,"title","draft",true)).rejects.toThrow("UNCERTAIN");
  vi.mocked(changeTopic).mockResolvedValueOnce({sent:true,url,number:7});
  expect(await createPull(plan,topic,"title","draft",true)).toBe(url);
  expect(stepError("GITHUB_UNCERTAIN")).toBe("gitStep.unknown");
});

it("取得した先・取り込み候補のコミットが事前の説明と同じ場合だけ確認に進む",async()=>{
  const remote={...plan.remote,head:"c".repeat(40)};
  const proceed:DeliveryPlan={...plan,next:"pull",remote};
  const branch={...source,root:source.workspace,target:"origin/feature",update:true,commit:remote.head,files:["x"],added:[],removed:[],canApply:true,reason:"" as const};
  vi.mocked(branchUpstream).mockResolvedValue("origin/feature");
  vi.mocked(fetchBranch).mockResolvedValue("origin/feature");
  vi.mocked(previewBranch).mockResolvedValue(branch);
  expect(await downloadPlan(proceed,active)).toEqual(branch);
  vi.mocked(previewBranch).mockResolvedValueOnce({...branch,commit:source.head});
  await expect(downloadPlan(proceed,active)).rejects.toThrow("CHANGED");
  vi.mocked(invoke).mockResolvedValueOnce({...target,repository:"qa/else"});
  await expect(downloadPlan(proceed,active)).rejects.toThrow("CHANGED");
  expect(fetchBranch).toHaveBeenCalledTimes(2);
});
