import { expect, it, afterEach } from "vitest";
import { latestResults } from "@/components/useRoutineResults";
import { PROJECT_RUN, savedRoutineStates } from "@/lib/office/store";
import type { Routine } from "@/lib/routines";

const target={id:"job", name:"制作", workspace:"D:/work", root:null, branch:null};
const item:Routine={id:"one",label:"まとめ",enabled:false,prompt:"まとめる",createdAt:10,target,
  schedule:{type:"daily",hour:13,minute:24}};
const current={...item,target:undefined};
function save() {
  localStorage.setItem(PROJECT_RUN+target.id,JSON.stringify({officeId:"job",log:[{id:"n",kind:"lead",text:"private"}],
    routineResults:[...["reported","failed","not-a-state"].map((state,i)=>({
      id:"one",label:"private",manual:false,startedAt:20+i,updatedAt:25+i,state,messageId:"n"})),
      {id:"two",label:"private",manual:true,startedAt:55,updatedAt:65,state:"waiting"}]}));
}
afterEach(()=>localStorage.removeItem(PROJECT_RUN+target.id));

it("会話と予定が一致する最新の有効な記録だけを一覧に渡す",()=>{
  save();
  const other={...item,id:"two"};
  const state=latestResults([item,other,current],[target],target.id);
  expect(state.get(item)?.row?.state).toBe("failed");
  expect(state.get(other)?.row?.state).toBe("waiting");
  expect(state.get(current)?.row?.state).toBe("failed");
  expect(JSON.stringify(savedRoutineStates(target.id))).not.toContain("private");
});
it("送り先の変更や再作成で無関係な前回結果を表示しない",()=>{
  save();
  expect(latestResults([item],[target,{...target}],null).size).toBe(0);
  expect(latestResults([current],[target],"elsewhere").size).toBe(0);
  expect(latestResults([item],[{...target,workspace:"D:/new"}],null).size).toBe(0);
  expect(latestResults([{...item,createdAt:45}],[target],target.id).size).toBe(0);
});
