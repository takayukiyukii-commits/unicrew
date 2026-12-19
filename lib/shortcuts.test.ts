import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindingsFrom, checkBindings, defaultBindings, eventKey, matchShortcut, resolveBindings,
  saveBindings, shortcutFor, shortcutKey, type Binding } from "./shortcuts";

const key = (text: string, opts: KeyboardEventInit = {}) => new KeyboardEvent("keydown",
  { key: text, ctrlKey: true, cancelable: true, ...opts });
const pc = defaultBindings("pc");
const custom: Binding[] = [{ action: "routines", when: "office", key: "Ctrl+Shift+K" }];
beforeEach(() => localStorage.clear());

describe("キー操作", () => {
  it("Windows と Mac の既定を区別し、ターミナルの行削除や終端入力には手を出さない", () => {
    expect(checkBindings(pc, "pc")).toBeNull();
    expect(checkBindings(defaultBindings("mac"), "mac")).toBeNull();
    expect(matchShortcut(pc, key("k"), "office", "pc")).toBe("palette");
    expect(matchShortcut(pc, key("k"), "terminal", "pc")).toBeUndefined();
    expect(matchShortcut(pc, key("p"), "terminal", "pc")).toBeUndefined();
    expect(matchShortcut(pc, key("p"), "office", "pc")).toBe("file");
    expect(matchShortcut(pc, key("O", { shiftKey: true }), "office", "pc")).toBe("preferred");
    expect(matchShortcut(pc, key("O", { shiftKey: true }), "terminal", "pc")).toBeUndefined();
    expect(shortcutFor(defaultBindings("mac"), "preferred", "office")).toBe("Cmd+Shift+O");
    expect(checkBindings([...pc, { action: "routines", key: "Ctrl+Shift+O", when: "office" }], "pc")?.reason).toBe("conflict");
    expect(shortcutFor(defaultBindings("mac"), "file", "past")).toBe("Cmd+P");
    expect(matchShortcut(pc, key("j"), "terminal", "pc")).toBeUndefined();
    expect(matchShortcut(pc, key("P", { shiftKey: true }), "terminal", "pc")).toBe("palette");
    expect(matchShortcut(pc, key("n"), "past", "pc")).toBeUndefined();
    const cmd = key(",", { ctrlKey: false, metaKey: true });
    expect(matchShortcut(defaultBindings("mac"), cmd, "office", "mac")).toBe("settings");
    expect(matchShortcut(pc, cmd, "office", "pc")).toBeUndefined();
    expect(shortcutFor(pc, "palette", "terminal")).toBe("Ctrl+Shift+P");
    expect(shortcutFor(pc, "palette", "office")).toBe("Ctrl+K");
    expect(eventKey(key("F6", { ctrlKey: false }), "pc")).toBe("F6");
  });

  it("日本語変換中の Ctrl 操作やほかの画面が処理したキーを奪わない", () => {
    const consumed = key("k");
    consumed.preventDefault();
    for (const e of [consumed, key("k", { isComposing: true }), key("k", { keyCode: 229 }),
      key("k", { altKey: true }), key("k", { metaKey: true }), key("k", { ctrlKey: false })]) {
      expect(eventKey(e, "pc")).toBeNull();
    }
  });

  it("同じキーは有効な場所が異なる時だけ使い分ける", () => {
    const split: Binding[] = [...custom, { key: "Ctrl+Shift+K", action: "office", when: "terminal" }];
    expect(checkBindings(split, "pc")).toBeNull();
    expect(matchShortcut(split, key("K", { shiftKey: true }), "terminal", "pc")).toBe("office");
    expect(matchShortcut(split, key("K", { shiftKey: true }), "office", "pc")).toBe("routines");
    expect(checkBindings([...split, { ...split[0], when: "outside" }], "pc")).toEqual({ reason: "conflict", index: 2, other: 0 });
    expect(checkBindings([...pc, { key: "Ctrl+Shift+P", action: "terminal", when: "terminal" }], "pc")?.reason).toBe("conflict");
  });

  it("形式違い・未知の操作・通常の編集・既存の会話移動・端末の入力を拒む", () => {
    for (const row of [null, {}, { ...custom[0], when: "unknown" }, { ...custom[0], extra: "x" },
      { ...custom[0], action: "run" }, { ...custom[0], key: "Cmd+K" }, { ...custom[0], key: "Ctrl+Shift+L" },
      { ...custom[0], key: "Ctrl+A" }, { ...custom[0], key: "Ctrl+Shift+V" },
      { ...custom[0], key: "Ctrl+K", when: "all" }, { ...custom[0], action: "new", when: "all" }]) {
      expect(checkBindings([row], "pc")).not.toBeNull();
      expect(bindingsFrom(JSON.stringify([row]), "pc")).toBeNull();
    }
    expect(checkBindings(Array(65).fill(custom[0]), "pc")).not.toBeNull();
    expect(bindingsFrom("invalid", "pc")).toBeNull();
  });

  it("共通とプロジェクトは独立させ、保存に失敗した場合と別窓の変更を守る", async () => {
    const shared = shortcutKey("pc");
    const local = shortcutKey("pc", "D:/資料");
    expect(local).toBe(shortcutKey("pc", "d:\\資料\\"));
    expect(local).not.toBe(shortcutKey("mac", "D:/資料"));
    expect(shortcutKey("mac", "/A")).not.toBe(shortcutKey("mac", "/a"));
    expect(await saveBindings("pc", null, null, null, custom)).toBe("saved");
    const raw = localStorage.getItem(shared);
    expect(resolveBindings(raw, null, "pc")).toEqual(custom);
    expect(await saveBindings("pc", "D:/資料", raw, null, [])).toBe("saved");
    expect(resolveBindings(raw, localStorage.getItem(local), "pc")).toEqual([]);
    expect(await saveBindings("pc", "D:/資料", raw, null, custom)).toBe("changed");
    expect(await saveBindings("pc", "D:/資料", raw, "[]", null)).toBe("saved");
    expect(resolveBindings(raw, "broken", "pc")).toEqual(custom);
    expect(resolveBindings("broken", null, "pc")).toEqual(pc);
    expect(await saveBindings("pc", null, null, null, pc)).toBe("changed");
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("容量不足"); });
    try {
      await expect(saveBindings("pc", null, raw, null, pc)).rejects.toThrow("容量不足");
      expect(localStorage.getItem(shared)).toBe(raw);
    } finally { set.mockRestore(); }
  });
});

it("会話内検索だけに Ctrl / Cmd + F を許し、ターミナルと別の操作には渡さない", () => {
  expect(matchShortcut(pc, key("f"), "office", "pc")).toBe("threadFind");
  expect(matchShortcut(pc, key("f"), "terminal", "pc")).toBeUndefined();
  expect(matchShortcut(defaultBindings("mac"), key("F", { ctrlKey: false, metaKey: true }), "office", "mac")).toBe("threadFind");
  expect(checkBindings([{ action: "threadFind", when: "all", key: "Ctrl+F" }], "pc")?.reason).toBe("reserved");
  expect(checkBindings([{ action: "new", when: "office", key: "Ctrl+F" }], "pc")?.reason).toBe("reserved");
});

it("会話と AI の操作を設定から変更・解除できる。端末や編集中のコピーには割り当てない", () => {
  for (const system of ["pc", "mac"] as const) {
    const base = defaultBindings(system);
    const keys = { ctrlKey: system === "pc", metaKey: system === "mac" };
    for (const [value, action] of [["[", "back"], ["]", "forward"], ["L", "worktree"], ["C", "copyReference"],
      ["ArrowUp", "previousAI"], ["ArrowDown", "nextAI"], ["m", "modelPicker"], ["G", "branch"]]) {
      const event = key(value, { ...keys, shiftKey: !["[", "]"].includes(value) });
      expect(matchShortcut(base, event, "office", system)).toBe(action);
      expect(matchShortcut(base, event, "terminal", system)).toBeUndefined();
      expect(matchShortcut(base, event, "past", system)).toBeUndefined();
      expect(matchShortcut(base.filter((item) => item.action !== action), event, "office", system)).toBeUndefined();
    }
    expect(matchShortcut(base, key("c", keys), "office", system)).toBeUndefined();
    expect(matchShortcut(base, key("{", { ...keys, shiftKey: true }), "office", system)).toBeUndefined();
  }
  const changed = pc.map((b) => b.action === "back" ? { ...b, key: "Ctrl+Shift+H" } : b);
  expect(checkBindings(changed, "pc")).toBeNull();
  expect(matchShortcut(changed, key("["), "office", "pc")).toBeUndefined();
  expect(matchShortcut(changed, key("h", { shiftKey: true }), "office", "pc")).toBe("back");
  for (const value of ["Ctrl+C", "Ctrl+V", "Ctrl+Shift+C", "Ctrl+Shift+ArrowDown"]) {
    expect(checkBindings([{ action: "palette", when: "outside", key: value }], "pc")?.reason).toBe("reserved");
  }
});

it("RUNner を開くキーを割り当てられ、その画面でも共通のキーが効く", () => {
  const mine = [...pc, { action: "runner" as const, key: "Ctrl+Shift+U", when: "outside" as const }];
  expect(checkBindings(mine, "pc")).toBeNull();
  expect(matchShortcut(mine, key("u", { shiftKey: true }), "office", "pc")).toBe("runner");
  expect(matchShortcut(pc, key("k"), "runner", "pc")).toBe("palette");
});

it("外した前のチャットのキーだけを落とし、本人が決めたほかのキーは残す", () => {
  const runner = { action: "runner" as const, key: "Ctrl+Shift+U", when: "outside" as const };
  const saved = [...pc, { action: "classic", key: "Ctrl+Shift+H", when: "outside" }, runner];
  expect(checkBindings(saved, "pc")).not.toBeNull();
  const kept = bindingsFrom(JSON.stringify(saved), "pc");
  expect(kept).toEqual([...pc, runner]);
  // 知らない操作名は従来どおり一覧全体を無効にする（落とすのは外した画面の分だけ）
  expect(bindingsFrom(JSON.stringify([...pc, { action: "classic2", key: "Ctrl+Shift+H", when: "outside" }]), "pc")).toBeNull();
});
