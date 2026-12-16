import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../tauri", () => ({ isTauri: () => true }));

import { splitLive, startLive, type LiveState, type LiveText } from "./live";

const second = () => new Float32Array(16_000).fill(0.2);
let states: LiveState[];
let texts: LiveText[];
let closes: { resolve: (text: string) => void; reject: (reason: string) => void };
let replies: ((part: { text: string; state: string }) => void)[];
let stop: AbortController;
const sent = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, data]) => data as { id: string; pcm: string });
const settle = () => vi.advanceTimersByTimeAsync(0);
const start = () => startLive({ model: "base", language: "ja", signal: stop.signal, onText: (t) => texts.push(t), onState: (s) => states.push(s) });
const answer = async (text: string, state = "on") => { replies.shift()!({ text, state }); await settle(); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  states = []; texts = []; replies = [];
  stop = new AbortController();
  invoke.mockImplementation((command: string) => {
    if (command === "voice_live") return new Promise<string>((resolve, reject) => { closes = { resolve, reject }; });
    if (command === "voice_live_push") return new Promise((resolve) => replies.push(resolve));
    if (command === "cancel_local_voice") { closes.reject("canceled"); return Promise.resolve(true); }
    return Promise.resolve();
  });
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe("途中の文字の濃さ", () => {
  it("前回と同じ前半だけを濃く出す", () => {
    expect(splitLive("", "今日は")).toEqual({ fixed: "", tentative: "今日は" });
    expect(splitLive("今日は雨", "今日は晴れです")).toEqual({ fixed: "今日は", tentative: "晴れです" });
    expect(splitLive("今日は晴れ", "今日")).toEqual({ fixed: "今日", tentative: "" });
    expect(splitLive("今日", "")).toEqual({ fixed: "", tentative: "" });
  });
  it("絵文字や濁点の途中では切らない", () => {
    expect(splitLive("\u{1F468}\u200D\u{1F469}", "\u{1F468}\u200D\u{1F467}")).toEqual({ fixed: "", tentative: "\u{1F468}\u200D\u{1F467}" });
    expect(splitLive("か", "か\u3099")).toEqual({ fixed: "", tentative: "か\u3099" });
  });
});

describe("話している間の音の送り方", () => {
  it("返事を待つ間は送らず、ためた分を後でまとめて送る", async () => {
    const live = start();
    await settle();
    live.push(new Float32Array(8_000));
    expect(sent("voice_live_push")).toHaveLength(0);
    live.push(new Float32Array(8_000));
    await settle();
    expect(sent("voice_live_push")).toHaveLength(1);
    live.push(second()); live.push(second());
    await settle();
    expect(sent("voice_live_push")).toHaveLength(1);
    await answer("", "loading"); // 準備中の返事には文字が無い
    expect(states).toEqual(["loading"]);
    live.push(second());
    await settle();
    expect(atob(sent("voice_live_push")[1].pcm)).toHaveLength(3 * 32_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await answer("今日は");
    expect(states.at(-1)).toBe("on");
    expect(texts).toEqual([{ fixed: "", tentative: "今日は" }]);
    live.push(second());
    await vi.advanceTimersByTimeAsync(2_000); // かかった3秒と同じだけ休む
    live.push(second());
    expect(sent("voice_live_push")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    live.push(second());
    await settle();
    expect(atob(sent("voice_live_push")[2].pcm)).toHaveLength(3 * 32_000);
    expect(new Set(invoke.mock.calls.map(([, data]) => data.id)).size).toBe(1);
  });

  it("1回が6秒を超えたら途中の文字をやめ、最後の変換は同じ裏方に頼む", async () => {
    const live = start();
    await settle();
    live.push(second());
    await settle();
    await vi.advanceTimersByTimeAsync(6_001);
    await answer("今日は");
    expect(states.at(-1)).toBe("slow");
    await vi.advanceTimersByTimeAsync(60_000);
    live.push(second());
    await settle();
    expect(sent("voice_live_push")).toHaveLength(1);
    const last = live.finish("AAAA");
    await settle();
    expect(sent("voice_live_finish")).toEqual([{ id: sent("voice_live_push")[0].id, pcm: "AAAA" }]);
    closes.resolve("今日は晴れです");
    expect(await last).toBe("今日は晴れです");
  });

  it("裏方が使えなければ null を返して、今までの変換に任せる", async () => {
    const live = start();
    await settle();
    closes.reject("tools");
    await settle();
    expect(states.at(-1)).toBe("off");
    live.push(second());
    expect(sent("voice_live_push")).toHaveLength(0);
    expect(await live.finish("AAAA")).toBeNull();
  });

  it("最後の音を渡せないときは、裏方が止まるまで待ってから戻す", async () => {
    const live = start();
    await settle();
    const base = invoke.getMockImplementation()!;
    let closed = false;
    invoke.mockImplementation((command: string) => {
      if (command === "voice_live_finish") return Promise.reject("changed");
      if (command === "cancel_local_voice") { setTimeout(() => { closed = true; closes.reject("canceled"); }, 500); return Promise.resolve(true); }
      return base(command);
    });
    const last = live.finish("AAAA").then((text) => ({ text, closed }));
    await vi.advanceTimersByTimeAsync(500);
    expect(await last).toEqual({ text: null, closed: true });
  });

  it("利用者の取り消しと、声が無いという結果は、変換をやり直さない", async () => {
    const quiet = start();
    await settle();
    const silent = quiet.finish("AAAA").catch(String);
    await settle();
    closes.reject("silent");
    expect(await silent).toBe("silent");
    const live = start();
    await settle();
    const before = states.length;
    const last = live.finish("AAAA").catch((e: Error) => e.message);
    stop.abort();
    expect(await last).toBe("canceled");
    expect(states).toHaveLength(before);
  });
});
