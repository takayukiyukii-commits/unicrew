import { beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { beforeFirstRequest, canCopyInstruction, forkConversation, sideConversation } from "./conversation-fork";
import { emptyRun, step } from "./engine";
import { __resetStoreForTest, isRunCurrent, loadOffices, loadRun, PROJECTS_KEY, saveFork, saveOffices, saveRun } from "./store";

function fixture() {
  const source = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "前の会話", workspace: "D:/sample", now: 1 }),
    autoMode: true, autoLevel: "full" as const, legacy: true };
  const run = emptyRun(source);
  const lead = source.staff[0].id;
  run.staff[lead].cliSessionId = "old-session";
  run.usage.inputTokens = 2300;
  run.log.push(
    { id: "s", kind: "system", text: "内部の知らせ", at: 1, staffId: null },
    { id: "q", kind: "question", text: "過去の質問", at: 2, staffId: lead, answered: true },
    { id: "a", kind: "boss", instruction: true, text: "依頼の本文", at: 3, staffId: null },
    { id: "b", kind: "lead", text: "答えの本文", at: 4, staffId: lead,
      work: { ms: 10, tools: [{ text: "道具の記録", error: false }] } },
    { id: "c", kind: "boss", text: "後の依頼", at: 5, staffId: null },
    { id: "d", kind: "lead", text: "後の返事", at: 6, staffId: lead });
  return { source, run, lead };
}

beforeEach(() => {
  vi.restoreAllMocks();
  __resetStoreForTest();
  localStorage.clear();
});

it("別の相談には取りまとめ役だけを連れていく。本文、許可、予約、下書きを保存内容に入れない", () => {
  const { source, run, lead } = fixture();
  const before = JSON.stringify({ source, run });
  const { office, state, draft } = sideConversation(source, run, "相談の内容", "side", 101, "ja", [source])!;
  expect(office.staff.map((s) => s.id)).toEqual([lead]);
  expect(office.autoLevel).toBe("ask");
  expect(office.autoMode).toBe(false);
  expect(office.workspace).toBe(source.workspace);
  expect(state.log).toHaveLength(1);
  expect(JSON.stringify(state)).not.toMatch(/相談の内容|old-session|答えの本文|依頼の本文/);
  expect(draft).toBe("相談の内容");
  expect(JSON.stringify({ source, run })).toBe(before);
  expect(sideConversation(source, { ...run, busy: true }, "別件", "busy", 102, "ja", [])).toBeNull();
  expect(sideConversation(source, run, "隠れ\u200B文字", "hid", 102, "ja", [])).toBeNull();
  expect(sideConversation(source, run, "", source.id, 102, "ja", [])).toBeNull();
});

it("引き継いだ履歴とこの会話での初回の依頼を区別する", () => {
  const { source, run } = fixture();
  expect(beforeFirstRequest(run)).toBe(false);
  expect(beforeFirstRequest(emptyRun(source))).toBe(true);
  const { state } = forkConversation(source, run, "b", "next", 100, "ja")!;
  expect(beforeFirstRequest(state)).toBe(true);
  expect(beforeFirstRequest({ log: state.log, busy: true })).toBe(false);
  state.log.push({ id: "notice", kind: "system", staffId: null, text: "知らせ", at: 101 });
  expect(beforeFirstRequest(state)).toBe(true);
  state.log.push({ id: "new", kind: "boss", staffId: null, text: "初回の依頼", at: 102 });
  expect(beforeFirstRequest(state)).toBe(false);
});

it("同じ会話を何度か分けても、一覧と予定の送り先で名前が重ならない", () => {
  const { source, run } = fixture();
  const list: import("./types").Office[] = [source];
  for (const id of ["one", "two", "three"]) {
    list.push(forkConversation(source, run, "b", id, 100, "ja", list)!.office);
  }
  expect(new Set(list.map((o) => o.name)).size).toBe(4);
  expect(list.at(-1)?.name).toBe(list[1].name + " (3)");
});

it("選んだ返事までを写す。前後の接続、権限、後の発言、道具の記録は持ち込まない", () => {
  const { source, run, lead } = fixture();
  const before = JSON.stringify({ source, run });
  const { office, state, draft } = forkConversation(source, run, "b", "next", 100, "ja")!;
  expect(office).toMatchObject({ id: "next", workspace: source.workspace, autoLevel: "ask", autoMode: false });
  expect(office.legacy).toBeUndefined();
  expect(office.staff).toEqual(source.staff);
  expect(office.staff[0]).not.toBe(source.staff[0]);
  expect(state.staff[lead].cliSessionId).toBeFalsy();
  expect(state.usage.inputTokens).toBe(0);
  expect(state.log.slice(0, -1).map((m) => m.text)).toEqual(["過去の質問", "依頼の本文", "答えの本文"]);
  expect(state.log[0].answered).toBe(true);
  expect(state.log.at(-1)?.handoffDraft).toBe(draft);
  expect(draft).not.toContain("依頼の本文");
  expect(draft).toContain("答えの本文");
  expect(JSON.stringify(state)).not.toMatch(/道具の記録|内部の知らせ|後の|old-session/);
  expect(JSON.stringify({ source, run })).toBe(before);
});

it("送信待ちを取り消した文や承認の記録を、元の指示として復活させない", () => {
  const { source, lead } = fixture();
  let state = step(emptyRun(source), source, { t: "boss", text: "最初の依頼", at: 1 }).run;
  state = step(state, source, { t: "boss", text: "削除予定", at: 2 }).run;
  expect(state.pending).toHaveLength(1);
  for (const text of ["/side 相談", "/clear", "/cl "]) {
    const edited = step(state, source, { t: "revise_queue", index: 0, queue: state.pending!, change: "edit", text, at: 3 });
    expect(edited.run.pending).toEqual(state.pending);
    expect(edited.effects).toEqual([]);
  }
  state = step(state, source, { t: "revise_queue", index: 0, queue: state.pending!, change: "remove", at: 3 }).run;
  expect(state.pending).toEqual([]);
  state = step(state, source, { t: "agent", staffId: lead, at: 4, ev: { kind: "assistant_text", text: "最初の返事" } }).run;
  state = step(state, source, { t: "agent", staffId: lead, at: 5, ev: { kind: "result", subtype: "success" } }).run;
  const id = state.log.find((m) => m.kind === "lead")!.id;
  state.log.unshift({ id: "old", kind: "boss", staffId: null, text: "OKを出しました", at: 0 });
  const fork = forkConversation(source, state, id, "new", 7, "ja")!;
  expect(fork.state.log.map((m) => m.text)).toContain("最初の依頼");
  expect(JSON.stringify(fork)).not.toMatch(/削除予定|OKを出しました/);
  expect(fork.draft).toContain("最初の返事");
});

it("長い引用と見えない文字は下書きだけを整え、本人の指示を入力欄に戻すときは省略しない", () => {
  const { source, run } = fixture();
  run.log[2].text = "A\u200B" + "文".repeat(1300);
  run.log[3].text = "B".repeat(1999) + "𠮷" + "C".repeat(3000);
  const { state, draft } = forkConversation(source, run, "b", "next", 100, "en")!;
  expect(state.log[2].text).toBe(run.log[3].text);
  expect(draft).toContain("Earlier reply");
  expect(draft).toContain("…");
  expect(draft).not.toMatch(/[\u200b\ud800-\udfff]/);
  expect(canCopyInstruction(draft)).toBe(true);
  expect(canCopyInstruction(run.log[2].text)).toBe(false);
  expect(canCopyInstruction("a".repeat(4001))).toBe(false);
  expect(canCopyInstruction("a".repeat(4000))).toBe(true);
});

it("作業中、予約中、別フォルダ、存在しない返事、重複番号では作成しない", () => {
  const { source, run } = fixture();
  const fork = () => forkConversation(source, run, "b", "next", 100, "ja");
  expect(forkConversation(source, run, "a", "next", 100, "ja")).toBeNull();
  expect(forkConversation(source, run, "missing", "next", 100, "ja")).toBeNull();
  expect(forkConversation({ ...source, worktree: { root: "D:/sample", source: "D:/base", branch: "test" } },
    run, "b", "next", 100, "ja")).toBeNull();
  run.busy = true;
  expect(fork()).toBeNull();
  run.busy = false;
  run.limitWait = {} as NonNullable<typeof run.limitWait>;
  expect(fork()).toBeNull();
  delete run.limitWait;
  run.log.push(run.log[3]);
  expect(fork()).toBeNull();
});

it("保存後に読み直しても選んだ所で止まり、元の会話も開ける", () => {
  const { source, run } = fixture();
  saveOffices([source]);
  loadRun(source);
  expect(saveRun(run)).toBe(true);
  const f = forkConversation(source, run, "b", "next", 100, "ja")!;
  expect(saveFork(source.id, [source], f.office, f.state)).toBe(true);
  expect(isRunCurrent(source.id)).toBe(true);
  expect(loadOffices()).toEqual([source, f.office]);
  expect(loadRun(f.office).log.at(-1)?.handoffDraft).toBe(f.draft);
  expect(loadRun(source).log.at(-1)?.text).toBe("後の返事");
});

it("別窓の変更、保存先の重複、一覧の容量不足では元の記録とほかの窓の追加を守る", () => {
  const { source, run } = fixture();
  saveOffices([source]);
  loadRun(source);
  saveRun(run);
  const f = forkConversation(source, run, "b", "next", 100, "ja")!;
  const write = () => saveFork(source.id, [source], f.office, f.state);
  const key = "unicrew.projects.run.v1.next";
  localStorage.setItem(key, "先に保存");
  expect(write()).toBe(false);
  expect(localStorage.getItem(key)).toBe("先に保存");
  localStorage.removeItem(key);
  saveOffices([source, { ...source, id: "other" }]);
  expect(write()).toBe(false);
  expect(loadOffices().at(-1)?.id).toBe("other");
  expect(localStorage.getItem(key)).toBeNull();
  saveOffices([source]);
  const original = Storage.prototype.setItem;
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (k === PROJECTS_KEY) throw Error("容量不足");
    original.call(this, k, v);
  });
  try {
    expect(write()).toBe(false);
    expect(localStorage.getItem(key)).toBeNull();
    expect(loadOffices()).toEqual([source]);
    expect(isRunCurrent(source.id)).toBe(true);
  } finally {
    spy.mockRestore();
  }
  localStorage.setItem("unicrew.projects.run.v1." + source.id, "別の窓の記録");
  expect(write()).toBe(false);
  expect(localStorage.getItem(key)).toBeNull();
});
