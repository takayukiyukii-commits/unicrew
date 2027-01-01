// 端末からの指示を受けられる条件。PC でどの画面・どの窓を開いているかは入力に無い。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadSettings, saveSettings } from "../../storage";
import { emptyRun } from "../engine";
import { changeStart, startSnapshot } from "../new-chat";
import { __resetStoreForTest, loadOffices, loadRun, PROJECT_RUN, saveOffices } from "../store";
import type { Office, OfficeInput, OfficeRun } from "../types";
import { makeOffice } from "./desk.fixture";
import { deskSource, type DeskHost } from "./source";

function setup() {
  let offices = [makeOffice("a"), makeOffice("b")];
  expect(saveOffices(offices)).toBe(true);
  let run: OfficeRun = loadRun(offices[0]);
  const state = { editing: false, moving: false, routine: "", room: true, live: true, failed: { run: false, offices: false }, takes: true };
  const begin = vi.fn<DeskHost["begin"]>(() => true), publish = vi.fn((list: Office[]) => { offices = list; });
  const assign = vi.fn<DeskHost["assign"]>(() => true);
  const dispatch = vi.fn((input: OfficeInput) => { if (state.takes) run = { ...run, log: [...run.log, { id: "n", kind: "boss", staffId: null, text: "text" in input ? String(input.text) : "", at: 1 }] }; });
  const host: DeskHost = {
    offices: () => offices, past: () => [], office: () => offices[0], run: () => run, runner: () => ({ dispatch, answerFromOwner: () => true }),
    live: () => state.live ? { deskChat: () => undefined, hasRoom: () => state.room, size: 2 } : null,
    settings: loadSettings, routine: (id) => id === state.routine, editing: () => state.editing, moving: () => state.moving,
    failed: () => state.failed, publish, begin, assign,
  };
  return { source: deskSource(host), state, begin, publish, assign, dispatch, offices: () => offices, run: () => run };
}
beforeEach(() => {
  localStorage.clear();
  __resetStoreForTest();
  saveSettings({ ...loadSettings(), authMode: "subscription" });
});
afterEach(() => localStorage.clear());

it("開いている会話は、作り替えている途中・切り替えの途中・保存できない間だけ受けない", () => {
  const { source, state, dispatch, offices, run } = setup();
  const chat = () => source.chat(offices()[0])!;
  expect(chat().ready()).toBe(true);
  expect(chat().dispatch({ t: "boss", text: "続き", at: 1 })).toBe(true);
  expect(run().log).toHaveLength(1);
  // 受け取られなかった指示を、受け取ったことにしない
  state.takes = false;
  expect(chat().dispatch({ t: "boss", text: "続き", at: 1 })).toBe(false);
  for (const change of [{ editing: true }, { moving: true }, { failed: { run: true, offices: false } }, { failed: { run: false, offices: true } }]) {
    const before = { ...state };
    Object.assign(state, change);
    expect(chat().ready()).toBe(false);
    expect(chat().dispatch({ t: "boss", text: "続き", at: 1 })).toBe(false);
    Object.assign(state, before);
  }
  saveSettings({ ...loadSettings(), authMode: "apikey" });
  expect(chat().ready()).toBe(false);
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it("新しい会話を一覧に足し、画面に出してから始める", () => {
  const { source, begin, publish, offices } = setup(), next = makeOffice("new");
  expect(source.start(next, "調べて")).toBeUndefined();
  expect(publish).toHaveBeenCalledWith(expect.arrayContaining([next]), next);
  expect(begin).toHaveBeenCalledWith(next, null, { t: "boss", text: "調べて", at: expect.any(Number) });
  expect(loadOffices().map((office) => office.id)).toEqual(["a", "b", "new"]);
  expect(offices()).toHaveLength(3);
  expect(source.start(next, "もう一度")).toBe("changed");
});

it.each(["throw", "refuse"])("始められなかった新しい会話を、空のまま一覧に残さない %s", (how) => {
  const { source, begin, offices } = setup();
  begin.mockImplementation(() => { if (how === "throw") throw new Error("start"); return false; });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(source.start(makeOffice("new"), "調べて")).toBe("failed");
    expect(offices().map((office) => office.id)).toEqual(["a", "b"]);
    expect(loadOffices().map((office) => office.id)).toEqual(["a", "b"]);
  } finally { warn.mockRestore(); }
});

it("閉じた会話を動かせないときは、理由を返して何も変えない", () => {
  const { source, state, begin, offices } = setup();
  const go = () => source.resume(offices()[1], null, { t: "boss", text: "続き", at: 1 });
  expect(go()).toBeUndefined();
  begin.mockReturnValueOnce(false);
  expect(go()).toBe("changed");
  begin.mockClear();
  // 渡す前に聞いても同じ理由が返る。付けた資料を移すのは、理由が無いときだけ
  const why = () => { const reason = go(); expect(source.blocked(offices()[1])).toBe(reason); return reason; };
  state.room = false; expect(why()).toBe("full"); expect(source.blocked()).toBe("full"); state.room = true;
  state.moving = true; expect(why()).toBe("pc_only"); expect(source.settled()).toBe(false); state.moving = false;
  state.live = false; expect(why()).toBe("pc_only"); state.live = true;
  state.routine = "b"; expect(why()).toBe("pc_only"); expect(source.blocked()).toBeUndefined(); state.routine = "";
  state.failed = { run: false, offices: true }; expect(why()).toBe("failed"); state.failed = { run: false, offices: false };
  expect(source.blocked(offices()[1])).toBeUndefined();
  // 別の窓が一覧を書き換えた直後は、読み直すまで受けない
  localStorage.setItem(PROJECT_RUN + "a", JSON.stringify(emptyRun(offices()[0])));
  expect(saveOffices([offices()[0]])).toBe(true);
  expect(go()).toBe("pc_only");
  expect(source.start(makeOffice("new"), "調べて")).toBe("pc_only");
  expect(begin).not.toHaveBeenCalled();
});

it("場所の無い会話・分けた作業場所・PC で決めたより強い会話は、端末から新しく作らない", () => {
  const { source, begin } = setup();
  for (const patch of [{ workspace: null }, { autoLevel: "full" as const }, { worktree: { root: "D:/wt", source: "D:/sample", branch: "x" } as never }])
    expect(source.start(makeOffice("new", patch), "調べて")).toBe("bad");
  expect(changeStart(startSnapshot(null), { shared: true }, { key: "permission", value: "mostlyAuto" }, "tools")).toBe("saved");
  expect(source.start(makeOffice("new", { autoLevel: "full" }), "調べて")).toBe("bad");
  expect(begin).not.toHaveBeenCalled();
  expect(source.start(makeOffice("new", { autoLevel: "tools" }), "調べて")).toBeUndefined();
  expect(begin).toHaveBeenCalledTimes(1);
});

const opus = { provider: "claude", choice: { model: "opus" } } as const;

it("開いている会話の AI は画面が替え、開いていない会話の AI は一覧を保存して画面に出す", () => {
  const { source, assign, publish, offices, run } = setup();
  expect(source.assign(offices()[0], null, opus, ["a"])).toBeUndefined();
  expect(assign).toHaveBeenCalledWith(offices()[0], run(), opus);
  expect(publish).not.toHaveBeenCalled();
  assign.mockReturnValueOnce(false);
  expect(source.assign(offices()[0], null, opus, ["a"])).toBe("failed");
  expect(source.assign(offices()[1], null, opus, ["a"])).toBeUndefined();
  expect(publish).toHaveBeenCalledTimes(1);
  for (const list of [offices(), loadOffices()]) expect(list.map((office) => office.staff.find((staff) => staff.lead)!.model)).toEqual(["sonnet", "opus"]);
});

it("別の窓で開いている会話・定期実行の途中・一覧を書けない間は、AI を替えない", () => {
  const { source, state, assign, publish, offices } = setup();
  const swap = (index: number, windows?: string[]) => source.assign(offices()[index], null, opus, windows);
  // どの窓で開いているかを調べられないときも替えない
  expect([swap(0), swap(0, []), swap(0, ["a", "a"]), swap(1), swap(1, ["a", "b"])]).toEqual(Array(5).fill("pc_only"));
  state.routine = "b"; expect(swap(1, ["a"])).toBe("pc_only"); state.routine = "";
  state.moving = true; expect(swap(0, ["a"])).toBe("pc_only"); state.moving = false;
  state.editing = true; expect(swap(0, ["a"])).toBe("failed"); state.editing = false;
  state.failed = { run: false, offices: true }; expect(swap(1, ["a"])).toBe("failed");
  expect(assign).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});
