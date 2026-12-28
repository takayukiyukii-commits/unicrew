// @vitest-environment node
import { expect, it } from "vitest";
import { grantReview, sameReview } from "./same-review";
import type { ToolReview } from "./tool-review";

function sample():ToolReview {
  return {scope:{connection:Symbol(),officeId:"a",args:"{}",live:()=>true},purpose:"share",action:"worktree_status",
    provider:"codex",title:"作業場所",detail:'{"branch":"main","files":2}',current:()=>true,expires:90_000};
}
it("同じ接続・場所・引数・表示内容をもう一度見せるときだけ有効",()=>{
  const q=sample();
  const grant=grantReview(q,10);
  expect(sameReview(grant,q,11)).toBe(true);
  const later={...q,expires:3_000_000};
  expect(sameReview(grant,later,1_800_010)).toBe(false);
  expect(sameReview(grant,later,1_800_009)).toBe(true);
  expect(sameReview(grant,q,90_000)).toBe(false);
  for (const change of [{args:'{"offset":0}'},{live:()=>false},{connection:Symbol()},{officeId:"b"}]) {
    expect(sameReview(grant,{...q,scope:{...q.scope!,...change}},11)).toBe(false);
  }
  for (const diff of [{provider:"claude"},{title:"別"},{detail:q.detail+" "},{current:()=>false},{action:"worktree_list"}] as const)
    expect(sameReview(grant,{...q,...diff},11)).toBe(false);
});

it("コマンド・本文・設定・ほかの依頼やファイルでは許可を引き継がない",()=>{
  for(const action of ["thread_read","thread_open","queue","settings_read","task_status","preview_read","run","Bash","Read","device_list","request_secret","worktree_status "])
    expect(grantReview({...sample(),action},10)).toBeNull();
  for(const purpose of ["run","change","remove","private","pick","send"] as const)
    expect(grantReview({...sample(),purpose},10)).toBeNull();
  expect(grantReview({...sample(),files:[]},10)).toBeNull();
  expect(grantReview({...sample(),scope:undefined},10)).toBeNull();
  expect(grantReview({...sample(),current:()=>false},10)).toBeNull();
});
