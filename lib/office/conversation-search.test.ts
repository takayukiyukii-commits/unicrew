import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nameSearchKey } from "../display-names/store";
import { bodyLines, findBody, searchBodies, type BodyCache, type SearchTarget } from "./conversation-search";
import { emptyRun } from "./engine";
import type { savedConversation } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office } from "./types";

const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話", workspace: "D:/one", now: 1 });
const office = (id: string): Office => ({ ...base, id });
const target = (id: string, stamp = "1"): SearchTarget => ({ office: office(id), stamp });
const log = (...lines: object[]) => lines.map((line, i) => ({ id: "m" + i, kind: "lead", staffId: null, at: i, ...line }));
const raw = (lines: object[], patch: object = {}) => JSON.stringify({ officeId: "o", log: lines, ...patch });
const find = (text: string, query: string) => findBody(bodyLines(raw(log({ text })), "o")!, nameSearchKey(query));
const open = () => new AbortController().signal;
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it("依頼・返事・質問・AI と直接話した分だけを、新しい順に取り出す", () => {
  const value = raw(log({ kind: "boss", text: "依頼" }, { text: "返事" }, { kind: "question", text: "質問" }, { kind: "system", text: "道具の知らせ" },
    { text: "途中", workOnly: true }, { text: "終わり", work: { ms: 1, tools: [{ text: "ファイルを読む", error: false }] } }, { kind: "boss", text: "まだ渡していない" }), {
    pending: ["【利用者から】まだ渡していない", "まだ渡していない"], permissions: [{ text: "実行の許可" }], autoLog: [{ text: "自動の許可" }],
    threads: { s: [{ role: "in", text: "渡された仕事", at: 9 }, { role: "direct", text: "直接の依頼", at: 10 }, { role: "out", text: "直接の返事", at: 11 },
      { role: "tool", text: "道具", at: 12 }, { role: "system", text: "停止", at: 13 }] },
  });
  expect(bodyLines(value, "o")!.map((line) => line.text)).toEqual(["直接の返事", "直接の依頼", "終わり", "質問", "返事", "依頼"]);
  expect(bodyLines(null, "o")).toEqual([]);
  for (const broken of [undefined, "", "{", "null", raw(log({ text: "a" })).replace('"o"', '"x"'), '{"officeId":"o"}']) expect(bodyLines(broken, "o")).toBeNull();
});

it("全角・半角、大文字・小文字、ひらがな・カタカナ、空白をそろえて当て、元の字のまま切り出す", () => {
  expect(find("先月の ＩＮＶＯＩＣＥ を送りました", "invoice")).toEqual({ before: "先月の ", hit: "ＩＮＶＯＩＣＥ", after: " を送りました" });
  expect(find("これはｶﾞｲﾄﾞです", "がいど")).toEqual({ before: "これは", hit: "ｶﾞｲﾄﾞ", after: "です" });
  expect(find("か\u3099いと\u3099 の先", "ガイド")).toEqual({ before: "", hit: "か\u3099いと\u3099", after: " の先" });
  expect(find("発行は㈱見本です", "株)見")?.hit).toBe("㈱見");
  expect(find("請求書の\n\n  話です", "の話")).toEqual({ before: "請求書", hit: "の 話", after: "です" });
  expect(find("請求書", "納品書")).toBeNull();
});

it("前後は30字ほど。絵文字の途中で切らない。当たりが多くても新しい1つだけ", () => {
  const hit = find("あ".repeat(50) + "見本" + "い".repeat(50), "見本")!;
  expect(hit).toEqual({ before: "…" + "あ".repeat(30), hit: "見本", after: "い".repeat(30) + "…" });
  const emoji = find("😀".repeat(40) + "あ見本い" + "😀".repeat(40), "見本")!;
  expect(emoji.before + emoji.after).not.toMatch(/(^|[^\ud800-\udbff])[\udc00-\udfff]|[\ud800-\udbff]([^\udc00-\udfff]|$)/);
  expect(findBody(bodyLines(raw(log({ text: "見本 1" }, { text: "見本 2" })), "o")!, "見本")?.after).toBe(" 2");
});

it("壊れた記録は数えて、ほかの会話は出す。保存には書かない", async () => {
  for (const [id, text] of [["a", "請求書の話"], ["c", "別の話"]])
    localStorage.setItem("unicrew.projects.run.v1." + id, JSON.stringify({ ...emptyRun(office(id)), log: log({ text }) }));
  localStorage.setItem("unicrew.projects.run.v1.b", "{壊れた");
  const before = JSON.stringify(localStorage);
  const found = await searchBodies({ targets: ["a", "b", "c", "none"].map((id) => target(id)), needle: "請求書", cache: new Map(), signal: open() });
  expect([...found!.hits.keys()]).toEqual(["a"]);
  expect(found!.unreadable).toBe(1);
  expect(JSON.stringify(localStorage)).toBe(before);
});

it("少しずつ読み、打ち直したらやめる。更新の時刻が同じ間は読み直さず、変わった会話だけ読む", async () => {
  const reads: string[] = [];
  let clock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const read: typeof savedConversation = (o) => { reads.push(o.id); clock += 2; return JSON.stringify({ officeId: o.id, log: log({ text: "見本" }) }); };
  const ids = Array.from({ length: 25 }, (_, i) => "o" + i);
  const cache: BodyCache = new Map();
  const stop = new AbortController();
  const first = await searchBodies({ targets: ids.map((id) => target(id)), needle: "見本", cache, signal: stop.signal, read, pause: async () => { stop.abort(); } });
  expect(first).toBeNull();
  expect(reads.length).toBeLessThanOrEqual(10);
  const search = (changed?: string) => searchBodies({ targets: ids.map((id) => target(id, id === changed ? "2" : "1")), needle: "見本", cache, signal: open(), read, pause: async () => {} });
  expect((await search())!.hits.size).toBe(25);
  expect([...reads].sort()).toEqual([...ids].sort());
  reads.length = 0;
  await search();
  expect(reads).toEqual([]);
  await search("o3");
  expect(reads).toEqual(["o3"]);
  await searchBodies({ targets: [target("o1")], needle: "見本", cache, signal: open(), read });
  expect([...cache.keys()]).toEqual(["o1"]);
});

it("手を離すのは時間だけで決める。軽い会話が何件あっても待たず、重い会話では1件ごとに離して途中を知らせる", async () => {
  let clock = 0, since = 0, pauses = 0, longest = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const search = async (count: number, cost: (i: number) => number) => {
    clock = since = pauses = longest = 0;
    const parts: number[] = [];
    const found = await searchBodies({ targets: Array.from({ length: count }, (_, i) => target("o" + i)), needle: "見本", cache: new Map(), signal: open(),
      read: (o) => { clock += cost(Number(o.id.slice(1))); return JSON.stringify({ officeId: o.id, log: log({ text: "見本" }) }); },
      progress: ({ hits }) => parts.push(hits.size),
      pause: async () => { pauses++; longest = Math.max(longest, clock - since); clock += 5; since = clock; } });
    expect(found!.hits.size).toBe(count);
    return { pauses, longest, parts };
  };
  expect(await search(1000, () => 0)).toEqual({ pauses: 0, longest: 0, parts: [] });
  // 12ms を超えたら離す。続けて読む長さは、12ms と最後の1件分まで。
  expect(await search(40, () => 1)).toEqual({ pauses: 3, longest: 13, parts: [13, 26, 39] });
  expect(await search(4, () => 50)).toEqual({ pauses: 3, longest: 50, parts: [1, 2, 3] });
});

it("100会話でも、続けて手をふさぐ時間は短い", async () => {
  const text = "今日の作業をまとめました。ファイルを直して、確かめてあります。".repeat(8);
  const body = (id: string) => JSON.stringify({ officeId: id, log: log(...Array.from({ length: 200 }, () => ({ text }))) });
  const saved = new Map(Array.from({ length: 100 }, (_, i) => ["o" + i, body("o" + i)]));
  // ほかの重い処理に割り込まれた回は長く出る。5回までやり直し、いちばん短い回で見る（区切らずに調べる作りなら、何回やっても長い）
  let best = Infinity;
  for (let round = 0; round < 5 && best >= 100; round++) {
    let since = performance.now(), longest = 0;
    const started = since;
    const mark = () => { longest = Math.max(longest, performance.now() - since); };
    const found = await searchBodies({ targets: [...saved.keys()].map((id) => target(id)), needle: "無い言葉", cache: new Map(), signal: open(),
      read: (o) => saved.get(o.id)!, pause: async () => { mark(); await new Promise((done) => setTimeout(done, 0)); since = performance.now(); } });
    mark();
    expect(found!.hits.size).toBe(0);
    console.info(`100会話（1会話 ${Math.round(saved.get("o0")!.length / 1000)}千字）：続けてふさいだ最長 ${longest.toFixed(1)}ms／全体 ${(performance.now() - started).toFixed(0)}ms`);
    // 実測は十数 ms。混んだ機械でも落ちないよう、人が引っかかりを感じる手前の 100ms を上限にする。
    best = Math.min(best, longest);
  }
  expect(best).toBeLessThan(100);
});
