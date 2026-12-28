import { expect, it } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { sideConversation } from "./conversation-fork";
import { adjacentConversations, displayHistory, quoteIntoDraft, relatedConversations } from "./side-history";
import { isRunCurrent, loadRun, savedConversation, saveRun } from "./store";

function pair() {
  const main = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
  const run = emptyRun(main);
  const side = sideConversation(main, run, "", "aside", 2, "ja", [main])!.office;
  return { main, run, side };
}

it("元・隣・孫は同じ順序にし、別世代・同名・別の枝・循環は混ぜない", () => {
  const {main,side} = pair();
  const sibling={...side,id:"sibling"};
  const child={...side,id:"child",sideOrigin:{id:side.id,createdAt:side.createdAt}};
  const all = [child,side,sibling,main,{...main,id:"unrelated"},{...side,id:"stale",sideOrigin:{id:main.id,createdAt:77}},
    {...side,id:"branch",localBranch:{current:"other",original:"master"}}];
  for(const current of [main,side,sibling,child]){
    expect(relatedConversations(current,all).map(({office})=>office)).toEqual([main,side,sibling,child]);
  }
  expect(relatedConversations(child,[...all,main])).toEqual([]);
  expect(relatedConversations({...main},all)).toEqual([]);
  const loop={...main,sideOrigin:{id:side.id,createdAt:side.createdAt}};
  expect(relatedConversations(side,[loop,side])).toEqual([]);
});

it("元の会話と別の相談は双方からたどれる。名前の一致だけで開かない", () => {
  const { main, side } = pair();
  const list = [main, side, { ...main, id: "other" }];
  expect(adjacentConversations(main, list)).toEqual([{ other: side, origin: false }]);
  expect(adjacentConversations(side, list)).toEqual([{ other: main, origin: true }]);
  expect(adjacentConversations(main, [...list, side])).toEqual([]);
  for (const changed of [
    { ...main, workspace: "D:/b" }, { ...main, createdAt: 22 }, { ...main, folderVisit: "moved" },
    { ...main, localBranch: { current: "docs", original: "main" } },
  ]) expect(adjacentConversations(side, [changed, side])).toEqual([]);
});

it("表示側は選択中の保存先も、別の会話の下書き・接続・承認も変えない", () => {
  const { main, side } = pair();
  const run = loadRun(main);
  run.staff[main.staff[0].id].cliSessionId = "old";
  run.log = [{ id: "a", kind: "lead", staffId: main.staff[0].id, text: "返事", at: 1 },
    { id: "b", kind: "system", staffId: null, text: "案内", handoffDraft: "下書き", at: 2 }];
  expect(saveRun(run)).toBe(true);
  loadRun(side);
  const raw = savedConversation(main);
  expect(displayHistory(raw, main.id)).toMatchObject([{ id: "a", text: "返事", user: false }, { id: "b", system: true }]);
  expect(JSON.stringify(displayHistory(raw, main.id))).not.toMatch(/下書き|old/);
  expect(displayHistory(raw, side.id)).toBeNull();
  expect(displayHistory("{", main.id)).toBeNull();
  expect(savedConversation(main)).toBe(raw);
  expect(isRunCurrent(side.id)).toBe(true);
});

it("引用は各行に印をつけ、見えない文字や長すぎる依頼を勝手に削らない", () => {
  expect(quoteIntoDraft("下書き", "/clear\r\n次")).toBe("下書き\n\n> /clear\n> 次\n");
  expect(quoteIntoDraft("", "不可\u200b視")).toBeNull();
  expect(quoteIntoDraft("a".repeat(3995), "確認して")).toBeNull();
});

it("送信待ちの変更や取消を残し、届いたか不明な指示と区別する", () => {
  const raw = JSON.stringify({ officeId: "o", log: [
    { id: "a", kind: "boss", text: "最初", instruction: false },
    { id: "b", kind: "system", text: "待ち列の文を変更" },
    { id: "c", kind: "boss", text: "途中追加", steering: "unknown" },
    { id: "d", kind: "boss", text: "送信済み", steering: "sent" },
  ] });
  expect(displayHistory(raw, "o")).toMatchObject([
    { unconfirmed: true }, { system: true }, { unconfirmed: true }, { unconfirmed: false },
  ]);
});

it("「この窓で続けると出ます」の案内は、図と道具の画面だけに付ける", () => {
  const line = (id: string, publication?: object) => ({ id, kind: "lead", text: id, ...(publication ? { publication } : {}) });
  const raw = JSON.stringify({ officeId: "o", log: [
    line("文"), line("途中", { form: "progress" }), line("結果", { form: "json" }), line("図", { form: "html" }), line("画面", { form: "app" }),
  ] });
  expect(displayHistory(raw, "o")!.map((row) => !!row.card)).toEqual([false, false, false, true, true]);
});
