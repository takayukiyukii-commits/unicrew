import { beforeEach, expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { currentProject, prepareProjectChange, projectEnabled, projectPage, projectProposal } from "./project-tools";
import { arrangement, listKey, revise } from "./conversation-list";
import { APP_SETTINGS_KEYS, SETTINGS } from "../settings-registry";
import type { Office } from "./types";

beforeEach(() => { localStorage.clear(); });

function fixture() {
  const source: Office = { ...buildOffice({ name: "元の会話", template: OFFICE_TEMPLATES[0], workspace: "C:/company" }),
    autoMode: true, autoLevel: "full" };
  source.staff[0].manual = "非公開の手順";
  const saved = [source, { ...source, workspace: "c:\\COMPANY", id: "second", name: "地図" },
    { ...source, workspace: "C:/private", id: "other", name: "秘密" }];
  const members = currentProject(source, saved)!;
  const offer = (action: string, title = "整理") => projectProposal(source, members, { action, title })!;
  return { source, saved, members, offer };
}
it("会話の道具と個別の許可がそろった場合だけ", () => {
  expect(projectEnabled({})).toBe(false);
  expect(projectEnabled({ conversationTools: true })).toBe(false);
  expect(projectEnabled({ projectTools: true })).toBe(false);
  expect(projectEnabled({ projectTools: true, conversationTools: true })).toBe(true);
  expect(APP_SETTINGS_KEYS).toContain("projectTools");
  expect(SETTINGS.find((s) => s.id === "projectTools")?.section).toBe("permissions");
});
it("フォルダや別のプロジェクト、個人の手順を渡さず、同じプロジェクトの題だけを返す", () => {
  const { source, saved, members } = fixture();
  expect(JSON.parse(projectPage(source, members, {})!)).toEqual({ conversations: [
    { current: true, title: "元の会話" }, { current: false, title: "地図" }], nextOffset: null });
  expect(currentProject(source, [...saved, source])).toBeNull();
  expect(currentProject({ ...source, updatedAt: 0 }, saved)).toBeNull();
  for (const args of [{ project: "other" }, { offset: -1 }, { offset: 2 }, { offset: 0.5 }])
    expect(projectPage(source, members, args)).toBeNull();
  const list = Array.from({ length: 21 }, (_, i) => ({ ...source, id: String(i) }));
  expect(JSON.parse(projectPage(source, list, {})!).nextOffset).toBe(20);
  expect(JSON.parse(projectPage(source, list, { offset: 20 })!).conversations).toHaveLength(1);
});
it("権限・削除・宛先・パス・隠し文字や既存の題を受け取らない", () => {
  const { source, members, offer } = fixture();
  for (const extra of [{ path: "C:/private" }, { id: "other" }, { force: true }, { autoMode: true }])
    expect(projectProposal(source, members, { action: "rename", title: "題", ...extra })).toBeNull();
  for (const title of ["", " 地図", "地図", "x\nxx", "x\u202ex", "a".repeat(41), "[[完了]]"]) expect(offer("create", title)).toBeNull();
  expect(offer("delete")).toBeNull();
});
it("改名は題と更新時刻だけ。確認後に別窓で会話が変われば止める", () => {
  const { source, saved, offer } = fixture();
  const change = offer("rename");
  expect(prepareProjectChange(change, source, saved, null, 4)).toEqual({ ...source, name: "整理", updatedAt: 4 });
  expect(prepareProjectChange(change, source, saved.slice(0, 1), null, 4)).toBeNull();
  const next = { ...source, autoLevel: "ask" as const };
  expect(prepareProjectChange(change, next, [next, saved[1]], null, 4)).toBeNull();
});
it("作成時は毎回聞く。新規プロジェクトは本人が選んだ未登録の場所だけ", () => {
  const { source, saved, offer } = fixture();
  const next = prepareProjectChange(offer("create"), source, saved, "C:/private", 5)!;
  expect(next).toMatchObject({ autoMode: false, autoLevel: "ask", workspace: source.workspace, name: "整理" });
  expect(next.id).not.toBe(source.id);
  expect(JSON.stringify(next)).not.toContain("非公開");
  for (const path of [null, "", "c:/PRIVATE/", "C:/company"])
    expect(prepareProjectChange(offer("register"), source, saved, path, 5)).toBeNull();
  expect(prepareProjectChange(offer("register"), source, saved, "C:/new", 5)?.workspace).toBe("C:/new");
});
it("話題は同じプロジェクトの分だけを渡し、ほかのプロジェクトの会話名も話題も出さない", () => {
  const { source, saved, members } = fixture();
  revise(arrangement(source), { topic: "旅行", tags: ["非公開の印"] });
  revise(arrangement(saved[2]), { topic: "秘密の話題" });
  const page = projectPage(source, members, {})!;
  expect(JSON.parse(page).conversations).toEqual([{ current: true, title: "元の会話", topic: "旅行" }, { current: false, title: "地図" }]);
  expect(page).not.toMatch(/秘密|非公開/);
});
it("話題の案は今の会話だけ。長い・見えない文字・いまと同じ話題・読めない整理は断る", () => {
  const { source, members, offer } = fixture();
  revise(arrangement(source), { topic: "Trip" });
  expect(offer("topic", "旅行")).toMatchObject({ source, action: "topic", title: "旅行", beforeTopic: { value: { topic: "Trip" } } });
  // 会話の題と同じ名前でも、話題には付けられる。
  expect(offer("topic", "地図")).toBeTruthy();
  expect(offer("topic", "x".repeat(32))).toBeTruthy();
  for (const title of ["x".repeat(33), "旅\u200b行", " 旅行", "", "Trip", "ＴＲＩＰ"]) expect(offer("topic", title), title).toBeNull();
  expect(projectProposal(source, members, { action: "topic", title: "旅行", id: "other" })).toBeNull();
  localStorage.setItem(listKey(source), "{");
  expect(offer("topic", "旅行")).toBeNull();
});
it("話題の案を出した後に整理が変わっていれば保存しない", () => {
  const { source, saved, offer } = fixture();
  const change = offer("topic", "旅行");
  expect(prepareProjectChange(change, source, saved, null, 4)).toBe(source);
  revise(arrangement(source), { topic: "別の話題" });
  expect(prepareProjectChange(change, source, saved, null, 4)).toBeNull();
});
