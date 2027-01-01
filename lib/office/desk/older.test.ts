// 長い会話。本体に残る200行より前の発言も、最初の1通まで RUNner で読める（PC は、移した行を IndexedDB から読む）。
import { beforeEach, expect, it, vi } from "vitest";
import { installMemoryIdb } from "../../../tests/memory-idb";
import { ROW_TEXT, type ChatRow } from "../../remote/desk/contract";
import { emptyRun } from "../engine";
import { allOlder, cutBefore, markOlderPrivate, putOlder } from "../older-rows";
import type { BossMessage, Office, OfficeRun } from "../types";
import { deskFixture, makeOffice } from "./desk.fixture";
import { findChats } from "./find";
import { chat, everyRow, said } from "./reader.fixture";

const idb = installMemoryIdb();
beforeEach(() => { idb.stores.clear(); });

const talk = (office: Office, count: number, patch: (i: number) => Partial<BossMessage> = () => ({})): BossMessage[] => Array.from({ length: count }, (_, i) =>
  ({ id: "m" + i, kind: i % 2 ? "lead" : "boss", staffId: i % 2 ? office.staff[0].id : null, text: "文" + i, at: 1000 + i, ...patch(i) }));
/** 新しい200行だけを本体に残し、前の行は置き場へ移した会話。 */
async function long(log: BossMessage[], office = makeOffice("long"), more: Partial<OfficeRun> = {}) {
  const old = log.length - 200, run = { ...emptyRun(office), ...more, log: cutBefore(log, old) };
  await putOlder(office.id, log.slice(0, old));
  const f = deskFixture([office]);
  f.save(office, run);
  return { f, office, run, old };
}
const texts = (rows: ChatRow[]) => rows.map((row) => "text" in row && row.text);
const ask = (f: ReturnType<typeof deskFixture>, op: string, args: object) => f.desk.read(op, { id: "long", ...args }, () => true);

it("600行の会話を、最初の1通まで、PC と同じ数・同じ順で読める", async () => {
  const log = talk(makeOffice("long"), 600), { f, office, run } = await long(log);
  expect(texts(await everyRow(f, "long"))).toEqual(log.map((row) => row.text));
  expect(await allOlder(office.id, run.log[0])).toHaveLength(400);
});

it("担当の行は起きた時刻の所に、取り込んだ履歴はいちばん前に入る。移した行との間で抜けない", async () => {
  const office = makeOffice("long"), staff = office.staff.find((member) => !member.lead)!, log = talk(office, 600);
  const threads = { [staff.id]: [{ id: "early", role: "in", text: "前の仕事", at: 1100 }, { id: "late", role: "out", text: "あとの報告", at: 1500 }] } as OfficeRun["threads"];
  const { f } = await long(log, office, { threads, importedChat: { key: "0".repeat(64), messages: [{ role: "user", text: "前の依頼" }, { role: "assistant", text: "前の答え" }] } });
  const rows = await everyRow(f, "long", 60), at = (phase: string) => rows.findIndex((row) => row.kind === "job" && row.phase === phase);
  expect(rows).toHaveLength(2 + 1 + 600 + 2);
  expect(texts(rows.slice(0, 4))).toEqual(["前の依頼", "前の答え", expect.stringContaining("2件"), "文0"]);
  expect(texts([rows[at("given") - 1], rows[at("given") + 1]])).toEqual(["文100", "文101"]);
  expect(texts([rows[at("reported") - 1], rows[at("reported") + 1]])).toEqual(["文500", "文501"]);
});

it("PC の時計が戻った会話でも、PC と同じ順で、1行も抜けない", async () => {
  const log = talk(makeOffice("long"), 600, (i) => i < 450 ? { at: 9000 + i } : {}), { f } = await long(log);
  expect(texts(await everyRow(f, "long"))).toEqual(log.map((row) => row.text));
});

it("長い発言の全文と作業の詳細も、移した行から渡す", async () => {
  const text = "あ".repeat(ROW_TEXT + 5);
  const { f } = await long(talk(makeOffice("long"), 300, (i) => i === 11 ? { text, work: { ms: 1, tools: [{ text: "Read a.ts" }] } as unknown as BossMessage["work"] } : {}));
  expect(said(await everyRow(f, "long"))[11]).toMatchObject({ cut: true, work: { tools: 1 } });
  expect(await ask(f, "chat.text", { row: "m11" })).toEqual({ data: { text } });
  expect(await ask(f, "chat.work", { row: "m11" })).toEqual({ data: { lines: [{ text: "Read a.ts" }] } });
  expect(await ask(f, "chat.text", { row: "none" })).toEqual({ why: "gone" });
});

it("移した行でも、鍵に見える文・担当への個別の指示は伏せる。後から印が付いた文も同じ", async () => {
  const office = makeOffice("long"), log = talk(office, 300, (i) => i === 3 ? { text: "password: hunter2hunter2" } : i === 5 ? { text: "手順は「非公開の段取り」です" } : {});
  const { f } = await long(log, office), all = async () => said(await everyRow(f, "long"));
  expect((await all())[3]).toMatchObject({ hidden: true });
  expect((await all())[5]).not.toHaveProperty("hidden");
  const secret = { ...office, staff: office.staff.map((staff, i) => i ? { ...staff, manual: "非公開の段取り" } : staff) };
  await markOlderPrivate(secret);
  f.offices[1] = { ...office };
  expect((await all())[5]).toMatchObject({ hidden: true });
  expect(JSON.stringify([await all(), await ask(f, "chat.text", { row: "m3" }), await ask(f, "chat.text", { row: "m5" })])).not.toMatch(/hunter2|段取り/);
});

it("置き場に無いときは「もう無い」と言わない。本体にある行は読める", async () => {
  const { f } = await long(talk(makeOffice("long"), 300)), { order, head } = chat(f, "long");
  idb.stores.clear();
  expect(head.older).toBe(true);
  expect(await ask(f, "chat.older", { before: order[0], limit: 40 })).toMatchObject({ data: { older: true } });
  await expect(ask(f, "chat.older", { before: "m101", limit: 40 })).rejects.toThrow();
  await expect(ask(f, "chat.text", { row: "m3" })).rejects.toThrow();
});

it("置き場を開けない PC でも、前の行の無い会話は、これまでどおり最初まで読める", async () => {
  vi.resetModules();
  idb.closed = true;
  const [fixture, reader] = await Promise.all([import("./desk.fixture"), import("./reader.fixture")]);
  const short = fixture.makeOffice("short"), f = fixture.deskFixture([short]);
  f.save(short, { ...emptyRun(short), log: talk(short, 60) });
  expect(await reader.everyRow(f, "short")).toHaveLength(60);
});

it("前の版に戻して使い、つながりの印が無くなった会話も、置き場にある行まで読める", async () => {
  const log = talk(makeOffice("long"), 600), { f, office, run } = await long(log);
  f.save(office, { ...run, log: log.slice(-200) });
  expect(chat(f, "long", 200).head.older).toBe(false);
  await new Promise((done) => setTimeout(done, 5));
  expect(chat(f, "long", 200).head.older).toBe(true);
  expect(texts(await everyRow(f, "long"))).toEqual(log.map((row) => row.text));
});

it("RUNner の検索も、移した行の中から探す", async () => {
  const { f } = await long(talk(makeOffice("long"), 600, (i) => i === 2 ? { text: "展示会の見積もりを作って" } : {}));
  expect((await findChats(f.source, { q: "展示会の見積", limit: 25 }, () => true)).rows).toMatchObject([{ id: "long", row: "m2" }]);
});
