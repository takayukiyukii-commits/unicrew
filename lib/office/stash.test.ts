// @vitest-environment node
import { describe, expect, it } from "vitest";
import { deleteStash, loadStash, looksLikeResend, MAX_STASH, MAX_STASH_TEXT, parseStash, pushStash, removeStash, saveStash } from "./stash";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

describe("下書きの退避", () => {
  it("一通に選んだモデルは本文と一緒に戻し、旧形式と不正なモデルは指定なしにする", () => {
    const first = pushStash([], "A", 1, "sonnet");
    const next = pushStash(first, "B", 2, "opus");
    const saved = JSON.stringify([...next, { id: "3", text: "C", at: 3 }, { id: "4", text: "D", at: 4, model: "bad" }]);
    expect(parseStash(saved).map((s) => s.model)).toEqual(["opus", "sonnet", undefined, undefined]);
    expect(pushStash(next, "B", 5, null).map((s) => s.model)).toEqual([undefined, "opus", "sonnet"]);
  });

  it("新しいものが先・空は置かない・同じ文は先頭へ寄せる・上限で古いものを捨てない", () => {
    let list = pushStash([], "  ", 1);
    expect(list).toEqual([]);
    list = pushStash(list, "A", 1);
    list = pushStash(list, "B", 2);
    list = pushStash(list, "A", 3);
    expect(list.map((x) => x.text)).toEqual(["A", "B"]);
    for (let i = 0; i < 10; i++) list = pushStash(list, `x${i}`, 10 + i);
    expect(list).toHaveLength(MAX_STASH);
    expect(list.map(v=>v.text)).toEqual(["x2","x1","x0","A","B"]);
    expect(pushStash(list,"6件目",42)).toBe(list);
    expect(pushStash(list,"B",43)[0].text).toBe("B");
    expect(pushStash([], "あ".repeat(MAX_STASH_TEXT + 9), 1)).toEqual([]);
    expect(pushStash([], "token: 送らない", 1)).toEqual([]);
    expect(removeStash(list, list[0].id).map((x) => x.text)[0]).toBe("x1");
  });
  it("別窓で置いた文があるときは古い一覧で上書きしない",()=>{
    const s=memory();
    const saved=pushStash([],"保留中",123);
    expect(saveStash("a",saved,s,[])).toBe(true);
    expect(saveStash("a",pushStash([],"新規",456),s,[])).toBe(false);
    expect(loadStash("a",s)).toEqual(saved);
    expect(saveStash("a",[],s,saved)).toBe(true);
  });

  it("会社ごとに保存して読み戻す。壊れた保存は空として読む。空にしたら保存先から消す", () => {
    const s = memory();
    const list = pushStash(pushStash([], "A", 1), "B", 2);
    expect(saveStash("o1", list, s)).toBe(true);
    expect(loadStash("o1", s).map((x) => x.text)).toEqual(["B", "A"]);
    expect(loadStash("o2", s)).toEqual([]);
    expect(parseStash("{壊れた")).toEqual([]);
    expect(parseStash(JSON.stringify([{ id: "a", text: "ok", at: 1 }, { id: 1, text: "x" }, "y"])).map((x) => x.id)).toEqual(["a"]);
    saveStash("o1", [], s);
    expect(s.m.has("unicrew.office.stash.v1.o1")).toBe(false);
    saveStash("o1", list, s);
    deleteStash("o1", s);
    expect(s.m.size).toBe(0);
    const broken = { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} };
    expect(saveStash("o1", list, broken)).toBe(false);
  });
});

describe("同じ依頼を続けて送るときの確かめ", () => {
  it("動いている間に、同じ文を2分以内にもう一度送るときだけ", () => {
    const last = { text: "サイトを作って", at: 1000 };
    expect(looksLikeResend("サイトを作って ", last, true, 2000)).toBe(true);
    expect(looksLikeResend("サイトを作って", last, false, 2000)).toBe(false);
    expect(looksLikeResend("別の依頼", last, true, 2000)).toBe(false);
    expect(looksLikeResend("サイトを作って", last, true, 1000 + 120_001)).toBe(false);
    expect(looksLikeResend("サイトを作って", null, true, 2000)).toBe(false);
  });
});
