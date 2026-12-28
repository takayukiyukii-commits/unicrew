// @vitest-environment node
import { expect,it } from "vitest";
import { changeRequests, type ChangeStatus } from "./change-review";
import { lineDraft, reviewLines, reviewRange, type DisplayRow } from "./line-review";

const status: ChangeStatus={history:{branch:"feature-one",commits:[{id:"a".repeat(40),title:"a"}],comparison:null},
  truncated:false,paths:[{file:"mixed",staged:true,working:true},{file:"other",staged:false,working:true}]};
const requests=changeRequests("D:/project",status,"ja");
const lines=reviewLines("a\nb\nc\nd\ne\n");
const rows=lines.map(after=>({after,same:false}));

it("開いた時点の履歴とファイルを引き継ぎ、同じファイルの2種類の差分を区別する",()=>{
  expect(requests.map(x=>[x.file,x.comparison])).toEqual([["mixed","staged"],["mixed","unstaged"],["other","head"]]);
  for(const req of requests)expect(req).toMatchObject({workspace:"D:/project",branch:"feature-one",head:"a".repeat(40)});
  expect(changeRequests("D:/project",{...status,history:null},"ja")).toEqual([]);
});

it("引用する行は逆順で選べる。外の行を足さず、折り畳んだ行を挟まない",()=>{
  const selected=reviewRange(rows,"after",4,2,false)!;
  expect(selected).toEqual(lines.slice(1,4));
  expect(lineDraft(requests[0],"after",lines[3],"質問","ja",selected)).toMatch(/2〜4行目）\n> b\n> c\n> d\n質問$/);
  expect(lineDraft(requests[0],"after",lines[3],"note","en",selected)).toContain("lines 2–4");
  const folded:DisplayRow[]=[rows[0],{folded:2},rows[3],rows[4]];
  expect(reviewRange(folded,"after",1,4,false)).toBeNull();
  expect(reviewRange(rows,"before",1,2,false)).toBeNull();
  expect(reviewRange(rows,"after",1,31,false)).toBeNull();
  expect(reviewRange(rows.slice(1),"after",1,3,true)).toBeNull();
  const same=lines.map(before=>({before,same:true}));
  expect(reviewRange(same,"before",2,3,false)).toBeNull();
  expect(reviewRange(same,"before",2,3,true)).toEqual(lines.slice(1,3));
});

it("長すぎる引用、連続していない行、鍵らしき内容は足さない",()=>{
  for(const selection of [[lines[0],lines[2]], [lines[0],{...lines[1],text:"password=private"}],
    [lines[0],{...lines[1],text:"a".repeat(4000)}], [lines[0],{...lines[1],text:"line\nbreak"}]]) {
    expect(lineDraft(requests[0],"after",lines[0],"note","en",selection)).toBeNull();
  }
});
