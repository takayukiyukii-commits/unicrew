// 端末からの検索。PC の一覧の検索と同じく題と本文から探し、伏せた文は手掛かりにもしない。
import { afterEach, expect, it } from "vitest";
import { emptyRun, leadOf } from "../engine";
import type { Office } from "../types";
import { deskFixture, makeOffice } from "./desk.fixture";
import { installMemoryIdb } from "../../../tests/memory-idb";
import { putOlder, rowKey } from "../older-rows";
import { findChats } from "./find";
import { placeOf } from "./places";

const talk = (box: ReturnType<typeof deskFixture>, office: Office, ...texts: string[]) => {
  const run = emptyRun(office);
  run.log = texts.map((text, i) => ({ id: office.id + "-" + i, kind: i % 2 ? "lead" as const : "boss" as const, staffId: i % 2 ? leadOf(office)!.id : null, text, at: 10 + i }));
  box.save(office, run);
};
const still = () => true;
afterEach(() => localStorage.clear());

it("題と本文の両方から探し、当たった行と前後の文を返す", async () => {
  const a = makeOffice("a", { name: "展示会の会場" }), b = makeOffice("b", { name: "見積もり" }), c = makeOffice("c", { name: "雑談" });
  const box = deskFixture([a, b, c]);
  talk(box, b, "金曜までに", "展示会の費用は 12 万円の見込みです");
  talk(box, c, "ありがとう");
  const { rows, cursor } = await findChats(box.source, { q: "展示会", limit: 25 }, still);
  expect(rows.map((row) => row.id).sort()).toEqual(["a", "b"]);
  expect(rows.find((row) => row.id === "b")).toMatchObject({ row: "b-1", title: "見積もり", text: expect.stringContaining("展示会の費用") });
  expect(rows.find((row) => row.id === "a")).toMatchObject({ title: "展示会の会場" });
  expect(cursor).toBeUndefined();
  expect((await findChats(box.source, { q: "  ", limit: 25 }, still)).rows).toEqual([]);
});

it("鍵・個別の指示の引用・ほかの場所の会話は、手掛かりにしない", async () => {
  const a = makeOffice("a", { name: "設定" }), b = makeOffice("b", { name: "別の場所", workspace: "D:/other" });
  const box = deskFixture([a, b]), secret = "password: hunter2-secret-value";
  leadOf(a)!.manual = "極秘の段取りで進める";
  talk(box, a, secret, "極秘の段取りで進めると書かれています");
  talk(box, b, "共通の言葉があります");
  expect((await findChats(box.source, { q: "hunter2", limit: 25 }, still)).rows).toEqual([]);
  expect((await findChats(box.source, { q: "極秘の段取り", limit: 25 }, still)).rows).toEqual([]);
  expect((await findChats(box.source, { q: "共通の言葉", limit: 25, project: placeOf(b) }, still)).rows.map((row) => row.id)).toEqual(["b"]);
  expect((await findChats(box.source, { q: "共通の言葉", limit: 25, project: placeOf(a) }, still)).rows).toEqual([]);
});

it("続きは前の終わりから探し、同じ会話を2回返さない", async () => {
  const offices = Array.from({ length: 30 }, (_, i) => makeOffice("c" + i, { name: "会議 " + i, updatedAt: 100 + i }));
  const box = deskFixture(offices), found: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 5; i++) {
    const page = await findChats(box.source, { q: "会議", limit: 12, ...(cursor ? { cursor } : {}) }, still);
    found.push(...page.rows.map((row) => row.id));
    if (!(cursor = page.cursor)) break;
  }
  expect(new Set(found).size).toBe(30);
  expect(found).toHaveLength(30);
});

it("古い行を読めなかった結果は覚えない。読めるようになったら、次の検索で見つかる", async () => {
  // 検索の控えは番号ごとなので、ほかの試験と違う番号にする
  const idb = installMemoryIdb(), long = makeOffice("long", { name: "記録" }), box = deskFixture([long]), run = emptyRun(long);
  const old = { id: "0", kind: "boss" as const, staffId: null, text: "最初の合言葉は山桜です", at: 10 };
  await putOlder(long.id, [old]);
  run.log = [{ id: "1", kind: "boss", staffId: null, text: "続きの話", at: 11, after: rowKey(old) }];
  box.save(long, run);
  const ask = async (q: string) => (await findChats(box.source, { q, limit: 25 }, still)).rows.map((row) => row.id);
  const kept = idb.stores.get("rows")!;
  idb.stores.set("rows", []);
  expect(await ask("山桜")).toEqual([]);
  expect(await ask("続きの話")).toEqual(["long"]);
  idb.stores.set("rows", kept);
  expect(await ask("山桜")).toEqual(["long"]);
});
