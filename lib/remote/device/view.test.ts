// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RelayFeed } from "../relay-link";
import type { JsonValue } from "../protocol";
import { applyView, emptyConv, onEvent, onSnapshot, type ConvState, type DeviceView } from "./view";

type Shown = Parameters<RelayFeed["next"]>[0];
const line = (i: number) => ({ name: i % 2 ? "あなた" : "AI", text: `行 ${i}` });
const shown = (o: Partial<Shown> & { lines: { name: string; text: string }[] }): Shown => ({ ok: true, stamp: "stamp-1", ...o }) as Shown;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as JsonValue;

/** PC の側（RelayFeed）が作る出来事とまとめを、順に並べる */
function feedOf(views: Shown[]) {
  const feed = new RelayFeed();
  return views.map((v) => {
    const ev = feed.next(v);
    if (!ev) throw new Error("変わっていない表示");
    return { data: json(ev.data), full: json(ev.full) };
  });
}

const views: Shown[] = [
  shown({ lines: [line(1)], title: "会話", canSend: true, running: false }),
  shown({ lines: [line(1), line(2)], title: "会話", canSend: false, running: true }),
  shown({ lines: [line(1), line(2), line(3)], title: "会話", canSend: false, running: true, terminal: "$ ls\na b" }),
  // 古い行が落ち、確認が出て、ターミナルが消える
  shown({ lines: [line(2), line(3), line(4)], title: "会話", canSend: false, running: false, question: { id: "q-1", text: "消してよい？", canAnswer: true } }),
  // 表示の印が変わり、行が全部入れ替わる
  shown({ stamp: "stamp-2", lines: [line(9)], title: "別の題", canSend: true, running: false }),
];

describe("端末の側：出来事から表示を組み立て直す", () => {
  it("PC が作った出来事を順に当てはめると、毎回 PC のまとめと同じ表示になる", () => {
    let state = emptyConv();
    feedOf(views).forEach((ev, i) => {
      const step = onEvent(state, i + 1, ev.data);
      expect(step.need).toBe("none");
      expect(step.changed).toBe(true);
      expect(step.state.view).toEqual(ev.full);
      expect(step.state.head).toBe(i + 1);
      state = step.state;
    });
    // 最初の 1 件は全体、2 件目からは差分（差分になっていないと、この試験は差分を確かめていない）
    const evs = feedOf(views);
    expect((evs[0].data as { since?: unknown }).since).toBeUndefined();
    expect((evs[1].data as { since?: unknown }).since).toBe((evs[0].full as { mark: string }).mark);
    expect((evs[1].data as { lines: unknown[] }).lines).toHaveLength(1);
  });

  it("まとめで置き換えてから、そのあとの続きを足せる", () => {
    const evs = feedOf(views);
    const snap = onSnapshot(emptyConv(), 3, evs[2].full);
    expect(snap.state).toEqual({ head: 3, view: evs[2].full });
    const next = onEvent(snap.state, 4, evs[3].data);
    expect(next.state.view).toEqual(evs[3].full);
    // 番号 0・null のまとめは「空の状態から」
    expect(onSnapshot(snap.state, 0, null)).toEqual({ state: emptyConv(), need: "none", changed: true });
    expect(onSnapshot(emptyConv(), 2, null).need).toBe("restart");
  });

  it("途中を受けずに、いちばん新しいまとめで追いついても、1 件ずつ受けたときと同じ表示になり、次の出来事が続く", () => {
    const evs = feedOf(views);
    // 1 件ずつ受けたときの、各番号の状態
    const states = [emptyConv()];
    evs.forEach((ev, i) => states.push(onEvent(states[i], i + 1, ev.data).state));
    for (let held = 0; held < evs.length; held++)
      for (let to = held + 1; to <= evs.length; to++) {
        const snap = onSnapshot(states[held], to, evs[to - 1].full);
        expect(snap).toEqual({ state: states[to], need: "none", changed: true });
        if (to < evs.length) expect(onEvent(snap.state, to + 1, evs[to].data)).toEqual({ state: states[to + 1], need: "none", changed: true });
      }
    // 毒味：次の 1 件が欠けたら続きを頼み、古い中身のまとめなら読み直す
    expect(onEvent(onSnapshot(states[1], 3, evs[2].full).state, 5, evs[4].data).need).toBe("resume");
    expect(onEvent(onSnapshot(states[1], 3, evs[1].full).state, 4, evs[3].data).need).toBe("restart");
  });

  it("同じ番号・前の番号は捨て、間が欠けたら続きを頼む（表示は変えない）", () => {
    const evs = feedOf(views);
    let state: ConvState = onEvent(emptyConv(), 1, evs[0].data).state;
    state = onEvent(state, 2, evs[1].data).state;
    expect(onEvent(state, 2, evs[1].data)).toEqual({ state, need: "none", changed: false });
    expect(onEvent(state, 1, evs[0].data)).toEqual({ state, need: "none", changed: false });
    expect(onEvent(state, 4, evs[3].data)).toEqual({ state, need: "resume", changed: false });
    expect(onEvent(state, -1, evs[0].data).changed).toBe(false);
    expect(onEvent(state, 1.5, evs[0].data).changed).toBe(false);
  });

  it("前の表示と合わない差分は当てはめず、最初から読み直す（一部だけの表示を出さない）", () => {
    const evs = feedOf(views);
    const state = onEvent(emptyConv(), 1, evs[0].data).state;
    // 2 件目を飛ばして 3 件目の差分を「次の番号」として渡す：印が合わない
    expect(onEvent(state, 2, evs[2].data)).toEqual({ state: emptyConv(), need: "restart", changed: true });
    // 何も持っていないのに差分が来た
    expect(onEvent(emptyConv(), 1, evs[1].data)).toEqual({ state: emptyConv(), need: "restart", changed: false });
  });

  it("形の違うものは当てはめない", () => {
    const evs = feedOf(views);
    const before = onEvent(emptyConv(), 1, evs[0].data).state.view as DeviceView;
    const delta = evs[1].data as { [k: string]: JsonValue };
    const bad: JsonValue[] = [
      null,
      "x",
      [],
      { ...delta, since: "0".repeat(32) },
      { ...delta, mark: "XYZ" },
      { ...delta, skip: -1 },
      { ...delta, skip: 2 },
      { ...delta, keep: 2 },
      { ...delta, keep: 0.5 },
      { ...delta, lines: [{ name: "a" }] },
      { ...delta, lines: "x" },
      { ...delta, same: "title" },
      { ...delta, same: ["stamp"] },
      { ...delta, same: ["mark"] },
      { ...delta, same: ["無い項目"] },
      { ...delta, same: Array.from({ length: 17 }, () => "title") },
      { ...delta, stamp: "だめな印" },
      { ...delta, ok: false },
      { ok: true, mark: "0".repeat(32), unchanged: true },
    ];
    for (const b of bad) expect(applyView(before, b), JSON.stringify(b)).toEqual({ ok: false });
    // 全体として届いたものも、印・表示の印・行がそろっていなければ読まない
    const full = evs[0].full as { [k: string]: JsonValue };
    for (const b of [{ ...full, mark: undefined }, { ...full, stamp: 1 }, { ...full, lines: [1] }, { ...full, ok: "yes" }])
      expect(applyView(null, json(b))).toEqual({ ok: false });
    // 変わっていない知らせは、印が同じときだけ
    expect(applyView(before, { ok: true, mark: before.mark, unchanged: true })).toEqual({ ok: true, view: before });
    expect(applyView(null, { ok: true, mark: before.mark, unchanged: true })).toEqual({ ok: false });
  });

  it("前と同じ項目に __proto__ を名指しされても、表示の型を壊さない", () => {
    const evs = feedOf(views);
    const before = JSON.parse(JSON.stringify(evs[0].full).replace('"ok":true', '"ok":true,"__proto__":{"polluted":true}')) as DeviceView;
    const delta = { ...(evs[1].data as object), same: ["__proto__"] } as JsonValue;
    const a = applyView(before, delta);
    expect(a.ok).toBe(true);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    if (a.ok) expect(Object.getPrototypeOf(a.view)).toBe(Object.prototype);
  });
});
