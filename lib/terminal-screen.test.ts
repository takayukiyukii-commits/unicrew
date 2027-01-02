import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerScreen, waitUntilDrawn, watchTyping } from "./terminal-screen";

// 「文が画面に出切るまで待つ」の、時間の決まり（端末の画面を通した試験は tests/terminal-send-waiting.test.tsx）
let screen = "";
let below = ""; // 打っている行より下の案内
let off: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  screen = below = "";
  off = registerScreen("a", { read: () => screen + below, typed: () => screen, drawn: async () => {} });
});
afterEach(() => { off(); vi.useRealTimers(); });

/** 待ち終わるまでの時間（ミリ秒）。画面は50ミリ秒ごとに draw で描き直す */
async function waited(text: string, draw: (ms: number) => string): Promise<number> {
  screen = draw(0);
  const wait = watchTyping("a", text);
  let ended = -1;
  const from = Date.now();
  void wait().then(() => { ended = Date.now() - from; });
  for (let ms = 0; ended < 0 && ms < 120_000; ms += 50) {
    screen = draw(ms);
    await vi.advanceTimersByTimeAsync(50);
  }
  return ended;
}

const text = "あいうえおかきくけこさしすせそたちつてと".repeat(10) + "ここで終わりです";

it("文の終わりが画面に出た時に、待つのをやめる（折り返し・枠の線・字下げは問わない）", async () => {
  const drawn = (ms: number) => text.slice(0, Math.floor(ms / 5)).replace(/(.{30})/g, "│ $1 │\n");
  expect(await waited(text, drawn)).toBeGreaterThanOrEqual(text.length * 5 - 50);
  expect(await waited(text, drawn)).toBeLessThan(text.length * 5 + 200);
});

it("長い文を [Pasted …] に縮めて出す AI では、それが出た時に待つのをやめる", async () => {
  expect(await waited(text, (ms) => ms < 300 ? "❯ " : "❯ [Pasted text #2 +12 lines]")).toBeLessThan(500);
});

it("前に送った同じ文が画面に残っていても、いま入れた分が出るまで待つ。前の分が上へ流れて消えても同じ", async () => {
  expect(await waited("続けて", (ms) => ms < 300 ? "› 続けて\n• はい\n› " : "› 続けて\n• はい\n› 続けて")).toBeGreaterThanOrEqual(300);
  const scrolled = (ms: number) => ms < 100 ? `› ${text}` : ms < 1000 ? `› ${text.slice(0, ms / 10)}` : `› ${text}`;
  const ms = await waited(text, scrolled);
  expect(ms).toBeGreaterThanOrEqual(1000);
  expect(ms).toBeLessThan(1200);
});

it("同じ言葉のくり返しでできた文でも、最後まで出てからやめる", async () => {
  const again = "この画面の文を短く直してください。ええと。".repeat(10);
  const drawn = (ms: number) => again.slice(0, Math.floor(ms / 5));
  expect(await waited(again, drawn)).toBeGreaterThanOrEqual(again.length * 5 - 50);
  // 欄が小さくて一部しか見えなくても、描き終わって1秒でやめる（長い文でも待たせすぎない）
  const long = again.repeat(8);
  const small = await waited(long, (ms) => long.slice(0, Math.floor(ms / 5)).slice(-50));
  expect(small).toBeGreaterThanOrEqual(long.length * 5 - 50);
  expect(small).toBeLessThan(long.length * 5 + 1_200);
  // 混んだ PC では、描いている途中で何秒か止まる。文の途中で止まっているうちは、やめない
  const half = 1_203;
  const paused = await waited(long, (ms) => long.slice(0, ms < half * 5 ? Math.floor(ms / 5) : ms < half * 5 + 4_000 ? half : half + Math.floor((ms - half * 5 - 4_000) / 5)).slice(-50));
  expect(paused).toBeGreaterThanOrEqual(long.length * 5 + 4_000 - 50);
});

it("同じ字が並んで終わる文でも、途中まで描いた所でやめない", async () => {
  for (const again of ["あ".repeat(39), `ここから下を直す${"-".repeat(60)}`])
    expect(await waited(again, (ms) => again.slice(0, Math.floor(ms / 20))), again).toBeGreaterThanOrEqual(again.length * 20 - 50);
});

it("受け取り終わるまで何も描かない AI では、長い文ほど長く待つ", async () => {
  const words = "please fix the copy button and run the tests again. ".repeat(12) + "Thank you, that is all.";
  // 待っている間に、文と関わりのない所が1回だけ動いても、早まらない
  const ms = await waited(words, (now) => now < 100 ? "› 例文A" : now < 3_000 ? "› 例文B" : `› ${words}`);
  expect(ms).toBeGreaterThanOrEqual(3_000);
  expect(ms).toBeLessThan(3_200);
});

it("文を出さない相手では、画面が動かないまま時間がたったら待つのをやめる。動き続けていても、上限で必ず終わる", async () => {
  expect(await waited("秘密", () => "Password:")).toBeLessThan(1_200);
  const spinning = await waited("秘密", (ms) => `作業中 ${ms}`);
  expect(spinning).toBeGreaterThanOrEqual(2_000);
  expect(spinning).toBeLessThan(2_300);
});

it("PC が混んでいて文が少しずつしか出てこなくても、出切るまで待つ。それでも1分で必ず終わる", async () => {
  // 横で動く時計があり、1文字に0.1秒かかる（206文字なら20秒）
  const slow = (each: number) => (ms: number) => `› ${text.slice(0, Math.floor(ms / each))}\n作業中 ${ms}`;
  const ms = await waited(text, slow(100));
  expect(ms).toBeGreaterThanOrEqual(text.length * 100 - 50);
  expect(ms).toBeLessThan(text.length * 100 + 200);
  // 欄が小さくて、文の頭が上へ流れた後も同じ（同じ文のくり返しでも）
  const again = "この変更について、画面ごとの動作を確認してテストを実行してください。".repeat(5) + "結果を表にまとめてください。失敗したものには理由を添えてください。";
  for (const long of [text, again]) expect(await waited(long, (now) => `› ${long.slice(0, Math.floor(now / 100)).slice(-80)}`), long).toBeGreaterThanOrEqual(long.length * 100 - 50);
  const never = await waited(text, slow(600));
  expect(never).toBeGreaterThanOrEqual(60_000);
  expect(never).toBeLessThan(60_200);
});

it("描いている途中で何秒か止まっても、まだ途中だと分かる間は待つ", async () => {
  /** 1文字に0.1秒かかり、at 文字目で pause ミリ秒止まる。欄に見えるのは、終わりの width 文字 */
  const stops = (all: string, at: number, pause: number, width: number) => (ms: number) =>
    `› ${all.slice(0, ms < at * 100 ? Math.floor(ms / 100) : Math.max(at, Math.floor((ms - pause) / 100))).slice(-width)}`;
  const twice = "設定の画面ごとの動作を確認してテストを実行してください。次にログインの画面ごとの動作を確認してテストを実行してください。";
  const long = `${"あいうえおかきくけこさしすせそたちつてと。".repeat(3)}${twice}`;
  for (const [all, at, width] of [
    [twice, twice.indexOf("。") + 1, 200], // 同じ終わりの文が2つある依頼の、1つめの終わり
    [twice, 10, 200],
    [long, long.indexOf("。次に") + 1, 40], // 欄が小さくて、文の頭が上へ流れた後
    [long, 30, 40],
  ] as const) {
    const ms = await waited(all, stops(all, at, 3_000, width));
    expect(ms, `${at}文字目`).toBeGreaterThanOrEqual(all.length * 100 + 3_000 - 50);
    expect(ms, `${at}文字目`).toBeLessThan(all.length * 100 + 3_000 + 1_200);
  }
  // 前に送った同じ依頼が上に残っていても、いま入れた分の途中で止まった所を、終わりと読まない。途中で上へ流れて消えても同じ
  const before = `› ${twice}\n\n• はい。終わりました。\n\n`;
  for (const gone of [Infinity, 500, 1_500, 4_000]) for (const at of [twice.indexOf("。") + 1, 10]) {
    const draw = stops(twice, at, 3_000, 200);
    const ms = await waited(twice, (now) => (now < gone ? before : "") + draw(now));
    expect(ms, `前の依頼が ${gone} で流れる・${at}文字目`).toBeGreaterThanOrEqual(twice.length * 100 + 3_000 - 50);
    expect(ms, `前の依頼が ${gone} で流れる・${at}文字目`).toBeLessThan(twice.length * 100 + 3_000 + 1_200);
  }
  // 文の頭の字が、打ち始めると消える案内の行にもあるとき。字の数は減っても、描き始めたことが分かる
  const latin = "Codex の画面ごとの動作を確認して、テストを実行してください。";
  const begun = stops(latin, 10, 3_000, 200);
  const ms = await waited(latin, (now) => (now < 100 ? "Ctrl+C で終了\n" : "") + begun(now));
  expect(ms).toBeGreaterThanOrEqual(latin.length * 100 + 3_000 - 50);
  expect(ms).toBeLessThan(latin.length * 100 + 3_000 + 1_200);
  // 欄の下の案内の頭（「100% …」の 1）が、文の次の字と同じとき。1文字先まで出たと読んで、2つめの同じ文の終わりへ飛ばない
  const numbered = "一覧を直して、もう一度テストを実行してください。1. 設定 2. 案内 の順に直して、もう一度テストを実行してください。";
  below = "\n\n  100% context left";
  const held = await waited(numbered, stops(numbered, numbered.indexOf("1."), 3_000, 200));
  below = "";
  expect(held).toBeGreaterThanOrEqual(numbered.length * 100 + 3_000 - 50);
  expect(held).toBeLessThan(numbered.length * 100 + 3_000 + 1_200);
  // 案内の頭が、文の最後の字と同じとき。最後の1字が出る前に、文の終わりがそろったと読まない（案内がすぐ下の行に出ていても同じ）
  for (const [ends, hint] of [["対象は0.15.1", "100% context left"], ["このまま進めてよいですか?", "? for shortcuts"]]) for (const gap of ["\n\n  ", "\n  "]) {
    const asked = `設定画面のバージョン表記を次の版に直してください。${ends}`;
    below = gap + hint;
    const ms = await waited(asked, stops(asked, asked.length - 1, 3_000, 200));
    below = "";
    expect(ms, `${ends}${gap}${hint}`).toBeGreaterThanOrEqual(asked.length * 100 + 3_000 - 50);
    expect(ms, `${ends}${gap}${hint}`).toBeLessThan(asked.length * 100 + 3_000 + 1_200);
  }
  // 途中までしか映さない欄なら、5秒でやめる。同じ文のくり返しを一度に描き、終わりかどうか分からないときも同じ
  for (const draw of [(ms: number) => `› ${text.slice(0, ms / 10).slice(0, 60)}`, () => `› ${"この画面の文を短く直してください。ええと。".repeat(9).slice(-50)}`]) {
    const all = draw(9_000).includes("ええと") ? "この画面の文を短く直してください。ええと。".repeat(9) : text;
    expect(await waited(all, (ms) => ms < 100 ? "› " : draw(ms))).toBeLessThan(6_000);
  }
});

it("描き終わりを待つ。時間のうちに描き終わらなければ、そうと分かる値を返す", async () => {
  expect(await waitUntilDrawn("a")).toBe(true);
  off();
  off = registerScreen("a", { read: () => screen, typed: () => screen, drawn: () => new Promise(() => {}) });
  const ended = vi.fn();
  void waitUntilDrawn("a").then(ended);
  await vi.advanceTimersByTimeAsync(2_900);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(ended).toHaveBeenCalledWith(false);
  // まだ開いていない端末では待たない（開いていないことは、書き込みのほうで分かる）
  off();
  expect(await waitUntilDrawn("a")).toBe(true);
});

it("閉じた端末は待たない", async () => {
  const wait = watchTyping("a", text);
  off();
  const ended = vi.fn();
  void wait().then(ended);
  await vi.advanceTimersByTimeAsync(60);
  expect(ended).toHaveBeenCalled();
});
