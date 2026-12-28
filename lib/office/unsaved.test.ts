// @vitest-environment node
import { expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { preserveEdits } from "./unsaved";

const a = buildOffice({ template: OFFICE_TEMPLATES[0], name: "A", workspace: "D:/src", now: 1 });
const b = { ...a, id: "b", name: "B" };
const edited = { ...a, name: "保存待ち", updatedAt: 2 };

it("一方の窓の未保存の会話名と他方の作業場所の変更を両方残す", () => {
  const moved = { ...b, workspace: "D:/moved" };
  expect(preserveEdits([a, b], [edited, b], [moved, a])).toEqual({ list: [moved, edited], conflicts: [] });
  expect(preserveEdits([a], [edited], [{ ...a, workspace: "D:/moved", updatedAt: 3 }])).toEqual({
    list: [{ ...edited, workspace: "D:/moved", updatedAt: 3 }], conflicts: [],
  });
});

it("同じ名前や権限で競合したら他の窓の変更を戻さず、未保存の内容を退避する", () => {
  const latest = { ...a, name: "別の窓", updatedAt: 3 };
  expect(preserveEdits([a], [edited], [latest])).toEqual({ list: [latest], conflicts: [edited] });
  const changed = { ...a, autoLevel: "full" as const };
  expect(preserveEdits([a], [changed], [latest])).toEqual({ list: [latest], conflicts: [changed] });
  expect(preserveEdits([a], [edited], [edited])).toEqual({ list: [edited], conflicts: [] });
});

it("他の窓で消した会話は復活させず、追加した会話を残す", () => {
  expect(preserveEdits([a], [edited], [b])).toEqual({ list: [b], conflicts: [edited] });
  expect(preserveEdits([a], [edited], [])).toEqual({ list: [], conflicts: [edited] });
});
