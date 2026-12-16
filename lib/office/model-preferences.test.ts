import { afterEach, describe, expect, it, vi } from "vitest";
import {
  editModelList, initialList, modelPrefsKey, orderedModels, parseModelList, pickerModels,
  readModelList, repairModelList, saveModelList, watchModelLists, type ModelPrefs,
} from "./model-preferences";
import { modelRows, selectable, type ChatModel, type ModelRow } from "./model-options";

const rows = modelRows("claude", { version: "2.1.346", models: [
  { id: "claude-opus-5-5", efforts: ["high", "max"] },
  { id: "claude-sonnet-5-5", efforts: ["high"] },
] });
const ids = (items: ModelRow[]) => items.map((r) => r.id);
const [a, b, c, d, e] = ids(rows);
const values = (replace: Partial<ModelPrefs> = {}) => ({ ...initialList(), ...replace });
const key = modelPrefsKey + "claude";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
  localStorage.removeItem(modelPrefsKey + "codex");
});

describe("表示用モデル一覧", () => {
  it("お気に入りの中、その他の中で保存した順番を守り、初めての候補を元の順で足す", () => {
    const prefs = values({ order: [c, b, d], favorites: [a, d] });
    expect(ids(orderedModels(rows, prefs))).toEqual([d, a, c, b, e]);
    expect(ids(rows)).toEqual([a, b, c, d, e]);
    expect(prefs.order).toEqual([c, b, d]);
    const moved = editModelList(rows, prefs, a, "up")!;
    expect(ids(orderedModels(rows, moved))).toEqual([a, d, c, b, e]);
    expect(editModelList(rows, moved, d, "down")).toBeNull();
    expect(editModelList(rows, moved, c, "up")).toBeNull();
    expect(editModelList(rows, moved, a, "up")).toBeNull();
    expect(editModelList(rows, moved, e, "down")).toBeNull();
    expect(editModelList(rows, moved, b, "favorite")!.favorites).toEqual([a, d, b]);
    expect(editModelList(rows, moved, a, "favorite")!.favorites).toEqual([d]);
  });

  it("一覧から一時的に消えた版も、再確認後は元の位置と選択条件に戻る", () => {
    const prefs = values({ hidden: [a], order: [d, b, c, e, a] });
    const stale = rows.filter((r) => r.id !== b);
    const moved = editModelList(stale, prefs, d, "down")!;
    expect(moved.order).toEqual([c, b, d, e, a]);
    expect(editModelList(stale, prefs, b, "favorite")).toBeNull();
    expect(ids(pickerModels(rows, moved))).toEqual([c, b, d, e]);
    const menu = pickerModels(rows, moved, a);
    expect(ids(menu)).toEqual([c, b, d, e, a]);
    expect(selectable(menu, { model: a, effort: "max" })).toBe(true);
    expect(selectable(menu, { model: a, effort: "persistent" })).toBe(false);
    expect(selectable(pickerModels(stale, moved, b), { model: b })).toBe(false);
  });

  it("表示する最後の候補を隠せない。別のモデルに勝手に置き換えない", () => {
    const almost = values({ hidden: [a, b, c, d] });
    expect(editModelList(rows, almost, e, "hide")).toBeNull();
    expect(editModelList(rows, almost, a, "hide")!.hidden).toEqual([b, c, d]);
    expect(ids(pickerModels(rows.slice(0, 2), almost))).toEqual([]);
    expect(ids(pickerModels(rows.slice(0, 2), almost, a))).toEqual([a]);
  });

  it("読めない内容、別のAIのID、重複、別の版の書式を上書きしない", () => {
    for (const value of [undefined, "", "…", "null", "[]", "a".repeat(96_001), '{"order":[]}',
      ...[values({ hidden: ["codex-default"] }), values({ order: [a, a] }), values({ favorites: ["fail" as ChatModel] }),
        { ...values(), future: true }].map((v) => JSON.stringify(v))]) {
      expect(parseModelList("claude", value)).toBeNull();
      expect(saveModelList("claude", value, values())).toBe("invalid");
    }
    expect(saveModelList("codex", null, values({ order: [b] }))).toBe("invalid");
    expect(parseModelList("codex", JSON.stringify(values({ order: Array.from({ length: 257 }, (_, i) => `gpt-${i}` as ChatModel) })))).toBeNull();
  });

  it("同じ設定を別窓から更新したら競合を検出し、元に戻しても他のAIをそのままにする", () => {
    const first = values({ hidden: [d], favorites: [a] });
    const second = values({ favorites: ["gpt-6.3-astra"] });
    const updated = vi.fn();
    const unsubscribe = watchModelLists(updated);
    try {
      expect(readModelList("claude")).toBeNull();
      expect(saveModelList("claude", null, first)).toBe("saved");
      expect(saveModelList("codex", null, second)).toBe("saved");
      expect(saveModelList("claude", null, values())).toBe("conflict");
      const raw = readModelList("claude");
      expect(parseModelList("claude", raw)).toEqual(first);
      expect(saveModelList("claude", raw, values())).toBe("saved");
      expect(readModelList("claude")).toBeNull();
      expect(parseModelList("codex", readModelList("codex"))).toEqual(second);
      window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
      expect(updated).toHaveBeenCalledTimes(3);
      window.dispatchEvent(new StorageEvent("storage", { key }));
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
      expect(updated).toHaveBeenCalledTimes(5);
    } finally { unsubscribe(); }
    window.dispatchEvent(new StorageEvent("storage", { key }));
    expect(updated).toHaveBeenCalledTimes(5);
  });

  it("初期化は読み取れない記録の退避に成功したときだけ。退避中の別窓の変更も保護する", () => {
    vi.spyOn(Date, "now").mockReturnValue(57);
    const backup = "unicrew.unreadable-preferences.57." + key;
    try {
      const bad = "old";
      const valid = JSON.stringify(initialList());
      localStorage.setItem(key, bad);
      expect(repairModelList("claude", valid)).toBe("invalid");
      expect(repairModelList("claude", "changed")).toBe("conflict");
      vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
      expect(repairModelList("claude", bad)).toBe("repairFailed");
      expect(readModelList("claude")).toBe(bad);
      const original = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation((k) => {
        if (k === backup && original.call(localStorage, k) === bad) localStorage.setItem(key, valid);
        return original.call(localStorage, k);
      });
      expect(repairModelList("claude", bad)).toBe("conflict");
      expect(readModelList("claude")).toBe(valid);
      vi.mocked(Storage.prototype.getItem).mockRestore();
      localStorage.setItem(key, bad);
      expect(repairModelList("claude", bad)).toBe("repairFailed");
      localStorage.removeItem(backup);
      expect(repairModelList("claude", bad)).toBe("saved");
      expect(readModelList("claude")).toBeNull();
      expect(localStorage.getItem(backup)).toBe(bad);
    } finally { localStorage.removeItem(backup); }
  });

  it("保存できないときは既存の値を変えず再度試せる", () => {
    const prefs = values({ hidden: [a] });
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
    expect(saveModelList("claude", null, prefs)).toBe("failed");
    expect(saveModelList("claude", null, prefs)).toBe("saved");
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => { throw Error("denied"); });
    expect(readModelList("claude")).toBeUndefined();
    expect(saveModelList("claude", undefined, initialList())).toBe("invalid");
    expect(parseModelList("claude", readModelList("claude"))).toEqual(prefs);
  });
});
