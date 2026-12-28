// @vitest-environment node
import { expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { currentStaffTerminal, sameStaffTerminal, staffTerminal } from "./staff-terminal";

const office = buildOffice({
  template: OFFICE_TEMPLATES.find((t) => t.id === "site")!,
  name: "試験", workspace: "D:/sample", now: 1,
});
const member = office.staff.find((s) => !s.lead)!;
const owner = staffTerminal(office, member)!;

it("通常の端末を使う取りまとめ役と作業場所のない会話では担当の端末を作らない", () => {
  expect(staffTerminal(office, office.staff.find((s) => s.lead)!)).toBeNull();
  expect(staffTerminal({ ...office, workspace: null }, member)).toBeNull();
});

it("表示名を変えても同じ端末を使い、同名の別担当と別の会話は分ける", () => {
  expect(currentStaffTerminal(owner, [{ ...office, name: "改名", staff: [{ ...member, provider: "codex" }] }])).toBe(true);
  expect(sameStaffTerminal(owner, { ...owner, staffId: "別の担当" })).toBe(false);
  expect(currentStaffTerminal(owner, [{ ...office, createdAt: 2 }])).toBe(false);
  expect(currentStaffTerminal(owner, [{ ...office, id: "別の会話" }])).toBe(false);
});

it("担当を特定できないときと作業場所の変更や往復の後は以前の端末を開き直さない", () => {
  expect(currentStaffTerminal(owner, [])).toBe(false);
  expect(currentStaffTerminal(owner, [office, office])).toBe(false);
  for (const patch of [
    { staff: [] }, { staff: [member, member] }, { staff: [{ ...member, lead: true }] },
    { workspace: null }, { workspace: "D:/other" }, { folderVisit: "new" },
    { localBranch: { current: "docs", original: "main" } },
  ]) {
    expect(currentStaffTerminal(owner, [{ ...office, ...patch }])).toBe(false);
  }
});
