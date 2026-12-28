// @vitest-environment node
import { expect, it } from "vitest";
import { sections, changeDetail, detailsLayout } from "./thread-details";
import { moveSideTab, showSideTab } from "./side-tabs";

it("重複・壊れた保存は補い、すべて隠さない", () => {
  expect(detailsLayout({order:["tasks","tasks"],hidden:[...sections]}).order).toHaveLength(sections.length);
  expect(detailsLayout({hidden:[...sections]}).hidden).toEqual([]);
  const last = detailsLayout({hidden:sections.slice(1)});
  expect(changeDetail(last,sections[0],"show")).toEqual(last);
  expect(changeDetail(last,"environment",-1)).toEqual(last);
});
it("詳細の項目と右欄の並べ替えを別々に保つ", () => {
  const details = changeDetail(changeDetail(detailsLayout(),"context","show"),"tasks",-1);
  const after = moveSideTab({details},"changes",1);
  expect(showSideTab(after,"inbox",false)?.details).toEqual(details);
  expect(details.order.indexOf("tasks")).toBe(sections.indexOf("tasks")-1);
  expect(details.hidden).toEqual(["context"]);
});
