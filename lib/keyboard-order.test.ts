// @vitest-environment node
import {describe,expect,it} from "vitest";
import {orderPreview} from "./keyboard-order";
import {hiddenSideTabs,reorderSideTabs,SIDE_TABS,sideTabOrder} from "./office/side-tabs";

describe("確定前の並べ替え",()=>{
  it("元の順も項目の内容も保持し、指定した場所に1項目だけ移す",()=>{
    const rows=Object.freeze([{name:"a"},{name:"b"},{name:"c"}]);
    const other=orderPreview(rows,0,2);
    expect(other.map(item=>item.name)).toEqual(["b","c","a"]);
    expect(other[2]).toBe(rows[0]);
    expect(orderPreview(other,2,0)).toEqual(rows);
    for(const [from,to] of [[0,0],[-1,2],[1,3],[0,2.5],[NaN,1]])expect(orderPreview(rows,from,to)).toBe(rows);
  });
  it("非表示を引き継ぎ、欠落や重複は受け付けない",()=>{
    const saved={hidden:["changes" as const]};
    expect(reorderSideTabs(saved,SIDE_TABS.slice(1))).toBe(saved);
    expect(reorderSideTabs(saved,["changes",...SIDE_TABS.slice(1)])).toBe(saved);
    const shifted=orderPreview(SIDE_TABS,2,0);
    const next=reorderSideTabs(saved,shifted);
    expect(sideTabOrder(next)).toEqual(shifted);
    expect(hiddenSideTabs(next)).toEqual(new Set(["changes"]));
    expect(reorderSideTabs(next,SIDE_TABS)).toEqual(saved);
  });
});
